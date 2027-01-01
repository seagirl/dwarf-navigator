const path = require('path');
const fs = require('fs');
const { resolveClassFilePath, resolveDslClassFilePath, parseMethodReturnType, getWorkspaceConfig } = require('./utils');
const xslate = require('./xslate');

const MAX_DEPTH = 6;

function findFieldChainAt(lineText, character) {
    const pattern = /\$(\w+)((?:\.\w+)+)/g;
    let m;
    while ((m = pattern.exec(lineText)) !== null) {
        if (character < m.index || character > m.index + m[0].length) continue;
        const segments = m[2].split('.').slice(1);
        let offset = m.index + 1 + m[1].length;
        for (let i = 0; i < segments.length; i++) {
            const start = offset + 1;
            const end = start + segments[i].length;
            if (character >= start && character <= end) {
                return { root: m[1], path: segments.slice(0, i + 1) };
            }
            offset = end;
        }
        return null;
    }
    return null;
}

function expandLocalRoot(document, root, path, line, depth = 0) {
    if (depth > MAX_DEPTH) return null;
    const decl = xslate.findVariableDeclaration(document, root, line);
    if (!decl) return { root, path };

    const text = document.lineAt(decl.line).text;
    const loop = text.match(/\bfor\s+\$(\w+)((?:\.\w+)*)\s*->\s*\(?\s*\$(\w+)/);
    if (loop && loop[3] === root) {
        return expandLocalRoot(document, loop[1], [...loop[2].split('.').slice(1), ...path], decl.line - 1, depth + 1);
    }
    const assign = text.match(new RegExp(`\\bmy\\s+\\$${root}\\s*=\\s*\\$(\\w+)((?:\\.\\w+)*)`));
    if (assign) {
        return expandLocalRoot(document, assign[1], [...assign[2].split('.').slice(1), ...path], decl.line - 1, depth + 1);
    }
    return null;
}

function classFromType(type) {
    let current = type.trim();
    for (;;) {
        const wrapped = current.match(/^(?:ArrayRef|Maybe|HashRef)\[(.*)\]$/);
        if (!wrapped) break;
        current = wrapped[1].trim();
    }
    return current.split('|').map(part => part.trim()).find(part => /^\w+(?:::\w+)+$/.test(part)) || null;
}

const findSubRegion = (file, name) => xslate.findSubRegion(file, name);

function uniqueContexts(contexts) {
    const seen = new Set();
    return contexts.filter(context => {
        const id = contextId(context);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
    });
}

function contextId(context) {
    if (context.kind === 'class') return `class:${context.className}`;
    if (context.kind === 'table') return `table:${context.table}`;
    return `${context.kind}:${context.variable || ''}:${context.file}:${context.from}:${context.to}`;
}

const ROW_PASSTHROUGH = new Set(['get_columns', 'first', 'next', 'all', 'refetch']);
const TYPED_KINDS = new Set(['class', 'table', 'query', 'sql']);

function schemaFiles() {
    const ctx = getWorkspaceConfig();
    if (!ctx) return [];
    const main = resolveClassFilePath(`${ctx.appPrefix}::DB::Schema`);
    if (!main) return [];
    const files = [main];
    const dir = main.replace(/\.pm$/, '');
    try {
        for (const entry of fs.readdirSync(dir)) {
            if (entry.endsWith('.pm')) files.push(path.join(dir, entry));
        }
    } catch (error) {
        return files;
    }
    return files;
}

function stepIntoTable(context, field) {
    if (ROW_PASSTHROUGH.has(field)) return { locations: [], next: [context] };

    const tableName = new RegExp(`^\\s*name\\s+['"]${context.table}['"]`);
    const column = new RegExp(`\\bname\\s*=>\\s*['"]${field}['"]`);
    for (const file of schemaFiles()) {
        const lines = xslate.readLines(file);
        const start = lines.findIndex(lineText => tableName.test(lineText));
        if (start < 0) continue;
        for (let i = start + 1; i < lines.length && !/^\s*\};/.test(lines[i]); i++) {
            if (column.test(lines[i])) {
                return { locations: [{ file, line: i, character: lines[i].indexOf(field) }], next: [] };
            }
            const list = lines[i].match(/\bcolumns\s*\(?\s*qw\s*[\/(\[{]([^\/)\]}]*)/);
            if (list && list[1].split(/\s+/).includes(field)) {
                return { locations: [{ file, line: i, character: lines[i].indexOf(field, list.index) }], next: [] };
            }
        }
        return { locations: [], next: [] };
    }
    return { locations: [], next: [] };
}

function statementEnd(lines, start) {
    const limit = subEnd(lines, start);
    let depth = 0;
    for (let i = start; i <= limit; i++) {
        for (const ch of lines[i]) {
            if (ch === '(' || ch === '[' || ch === '{') depth++;
            else if (ch === ')' || ch === ']' || ch === '}') depth--;
        }
        if (depth <= 0 && /;\s*$/.test(lines[i])) return i;
    }
    return limit;
}

function queryContext(file, lines, line, variable) {
    let from = line;
    if (variable) {
        const start = subRange(lines, line);
        const assign = new RegExp(`\\$${variable}\\s*=(?![=~])`);
        from = -1;
        for (let i = line; i >= start; i--) {
            if (assign.test(lines[i])) { from = i; break; }
        }
        if (from < 0) return null;
    }
    return { kind: 'query', file, lines, from, to: statementEnd(lines, from) };
}

function realTableName(context, alias) {
    const bounds = context.query || context;
    const derived = new RegExp(`\\bFROM\\s+(\\w+)\\s*\\)\\s*${alias}\\b`, 'i');
    for (let i = bounds.from; i <= bounds.to; i++) {
        const m = context.lines[i].match(derived);
        if (m) return m[1];
    }
    return alias;
}

function jsonRowContext(context, lineText) {
    const m = lineText.match(/row_to_json\((\w+)\)/i);
    return m ? { kind: 'table', table: realTableName(context, m[1]) } : null;
}

function stepIntoQuery(context, field) {
    if (ROW_PASSTHROUGH.has(field)) return { locations: [], next: [context] };
    const { file, lines, from, to } = context;
    const locations = [];
    const next = [];

    const perlAlias = new RegExp(`=>\\s*['"]${field}['"]\\s*\\)`);
    for (let i = from; i <= to; i++) {
        const m = lines[i].match(perlAlias);
        if (!m) continue;
        locations.push({ file, line: i, character: lines[i].indexOf(field, m.index) });
        const table = jsonRowContext(context, lines[i]);
        if (table) { next.push(table); continue; }
        let start = i;
        while (start > from && !/->\s*select\s*\(/.test(lines[start])) start--;
        next.push({ kind: 'sql', file, lines, from: start, to: i, query: { from, to } });
    }
    if (locations.length > 0) return { locations, next };

    const word = new RegExp(`(?<![\\w.>$])${field}(?![\\w])(?!\\s*=>)`);
    for (let i = from; i <= to; i++) {
        if (!/->\s*select\s*\(\s*\{/.test(lines[i])) continue;
        for (let j = i; j <= to; j++) {
            const text = j === i ? lines[j].replace(/^.*->\s*select\s*\(\s*\{/, '') : lines[j];
            const m = text.match(word);
            if (m) {
                locations.push({ file, line: j, character: lines[j].length - text.length + m.index });
                break;
            }
            if (/\}\s*\)/.test(lines[j])) break;
        }
    }
    if (locations.length > 0) return { locations, next };

    return stepIntoSql({ kind: 'sql', file, lines, from, to, query: { from, to } }, field);
}

function stepIntoSql(context, field) {
    if (ROW_PASSTHROUGH.has(field)) return { locations: [], next: [context] };
    const { file, lines, from, to } = context;
    const alias = new RegExp(`\\bAS\\s+${field}\\b`, 'i');
    const column = new RegExp(`^\\s*(?:\\w+\\.)*(${field})\\s*,?\\s*$`);

    const matches = [];
    let depth = 0;
    const net = (text) => {
        let value = 0;
        for (const ch of text) {
            if (ch === '(') value++;
            else if (ch === ')') value--;
        }
        return value;
    };
    for (let i = from; i <= to; i++) {
        const text = lines[i];
        const a = text.match(alias);
        const c = a ? null : text.match(column);
        if (a) {
            matches.push({ line: i, character: text.indexOf(field, a.index), depth: depth + net(text.substring(0, a.index)), isAlias: true });
        } else if (c) {
            const character = c.index + c[0].indexOf(c[1]);
            matches.push({ line: i, character, depth: depth + net(text.substring(0, character)), isAlias: false });
        }
        depth += net(text);
    }
    if (matches.length === 0) return { locations: [], next: [] };

    const shallowest = Math.min(...matches.map(found => found.depth));
    const locations = [];
    const next = [];
    for (const found of matches.filter(candidate => candidate.depth === shallowest)) {
        locations.push({ file, line: found.line, character: found.character });
        if (!found.isAlias) continue;
        const table = jsonRowContext(context, lines[found.line]);
        if (table) { next.push(table); continue; }

        let balance = 0;
        let open = -1;
        for (let i = found.line; i >= from && open < 0; i--) {
            const text = i === found.line ? lines[i].substring(0, found.character) : lines[i];
            for (let k = text.length - 1; k >= 0; k--) {
                if (text[k] === ')') balance++;
                else if (text[k] === '(') balance--;
                if (balance === 0 && text[k] === '(') { open = i; break; }
            }
        }
        if (open >= 0 && open < found.line) next.push({ kind: 'sql', file, lines, from: open, to: found.line, query: context.query });
    }
    return { locations, next };
}

function stepIntoAssignments(context, field, depth) {
    const assign = new RegExp(`\\$${context.variable}\\s*->\\s*\\{\\s*['"]?${field}['"]?\\s*\\}\\s*(?:\\|\\||//)?=(?![=~])`);
    const locations = [];
    const next = [];
    for (let i = context.from; i <= context.to; i++) {
        const m = context.lines[i].match(assign);
        if (!m) continue;
        locations.push({ file: context.file, line: i, character: context.lines[i].indexOf(field, m.index) });
        if (depth <= MAX_DEPTH) next.push(...resolveExpression(context.file, context.lines, i, m.index + m[0].length, depth + 1));
    }
    return { locations, next };
}

function callContexts(region, depth) {
    if (!region) return [];
    const contexts = [region];
    if (depth > MAX_DEPTH) return contexts;

    const declared = parseMethodReturnType(region.lines.slice(0, region.to + 1), region.from);
    const declaredClass = declared ? classFromType(declared.type) : null;
    if (declaredClass) contexts.push({ kind: 'class', className: declaredClass });

    for (let i = region.from; i <= region.to; i++) {
        const m = region.lines[i].match(/\breturn\s+(?!;|unless\b|if\b)/);
        if (!m) continue;
        contexts.push(...resolveExpression(region.file, region.lines, i, m.index + m[0].length, depth + 1));
    }

    const typed = contexts.some(context => TYPED_KINDS.has(context.kind));
    const candidates = typed ? contexts.slice(1) : contexts;

    const seen = new Set();
    return candidates.filter(context => {
        const id = contextId(context);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
    });
}

function balancedRegion(file, lines, line, column) {
    let depth = 0;
    for (let i = line; i < lines.length; i++) {
        const text = i === line ? lines[i].substring(column) : lines[i];
        for (const ch of text) {
            if (ch === '{' || ch === '[' || ch === '(') depth++;
            else if (ch === '}' || ch === ']' || ch === ')') depth--;
            if (depth <= 0 && (ch === '}' || ch === ']' || ch === ')')) {
                return { kind: 'region', file, lines, from: line, to: i };
            }
        }
    }
    return { kind: 'region', file, lines, from: line, to: line };
}

function subRange(lines, line) {
    const start = xslate.findEnclosingSub(lines, line);
    return start < 0 ? 0 : start;
}

function findArgType(lines, line, name) {
    const start = subRange(lines, line);
    const pattern = new RegExp(`(?:^|[\\s{,(])['"]?${name}['"]?\\s*=>\\s*['"]([^'"]+)['"]`);
    for (let i = start; i < lines.length; i++) {
        if (i > start && /^\}/.test(lines[i])) break;
        const m = lines[i].match(pattern);
        if (!m) continue;
        const className = classFromType(m[1]);
        if (className) return [{ kind: 'class', className }];
    }
    return [];
}

function subEnd(lines, start) {
    let end = start;
    while (end + 1 < lines.length && !/^\}/.test(lines[end])) end++;
    return end;
}

function resolveVariable(file, lines, line, name, depth) {
    if (depth > MAX_DEPTH) return [];
    const start = subRange(lines, line);
    const assign = new RegExp(`\\$${name}\\s*=(?![=~])\\s*`);
    const contexts = [];
    let assigned = false;
    for (let i = line; i >= start; i--) {
        const m = lines[i].match(assign);
        if (!m) continue;
        if (i === line && depth === 0) continue;
        assigned = true;
        contexts.push(...resolveExpression(file, lines, i, m.index + m[0].length, depth + 1));
    }
    if (!assigned) return findArgType(lines, line, name);

    contexts.push({ kind: 'assign', variable: name, file, lines, from: start, to: subEnd(lines, start) });
    return uniqueContexts(contexts);
}

function resolveExpression(file, lines, line, column, depth = 0) {
    if (depth > MAX_DEPTH) return [];
    const full = lines[line].substring(column);
    const expr = full.replace(/^\s*\+?\s*/, '');
    const exprColumn = column + (full.length - expr.length);

    const typeString = expr.match(/^['"]([\w:\[\]| ]+)['"]/);
    if (typeString) {
        const className = classFromType(typeString[1]);
        return className ? [{ kind: 'class', className }] : [];
    }

    if (/^[{\[(]/.test(expr)) {
        const region = balancedRegion(file, lines, line, exprColumn);
        if (expr[0] !== '[') return [region];
        return [region, ...resolveExpression(file, lines, line, exprColumn + 1, depth + 1)];
    }

    let contexts = [];
    let rest = expr;
    let m;
    const dslMap = xslate.getDslClassMap();
    const dslPattern = new RegExp(`^(${Object.keys(dslMap).join('|')})\\(\\s*['"]([\\w:]+)['"]\\s*\\)\\s*->\\s*(\\w+)`);

    if ((m = expr.match(/^(?:\$?\w+\s*->\s*)*db\s*->\s*(?:single|search|find_or_create|insert|lookup)\s*\(\s*['"](\w+)['"]/))) {
        return [{ kind: 'table', table: m[1] }];
    } else if ((m = expr.match(/^(?:\$?\w+\s*->\s*)*db\s*->\s*(?:search_by_sql|single_by_sql|search_named)\s*\(\s*(?:\$(\w+))?/))) {
        const query = queryContext(file, lines, line, m[1]);
        return query ? [query] : [];
    } else if ((m = expr.match(/^([A-Z]\w*(?:::\w+)+)\s*->\s*(\w+)/))) {
        contexts = m[2] === 'new'
            ? [{ kind: 'class', className: m[1] }]
            : callContexts(findSubRegion(resolveClassFilePath(m[1]), m[2]), depth);
        rest = expr.substring(m[0].length);
    } else if ((m = expr.match(/^(?:self|\$self|\$class|__PACKAGE__)\s*->\s*(\w+)/))) {
        contexts = callContexts(findSubRegion(file, m[1]), depth);
        rest = expr.substring(m[0].length);
    } else if ((m = expr.match(dslPattern))) {
        contexts = callContexts(findSubRegion(resolveDslClassFilePath(dslMap[m[1]], m[2]), m[3]), depth);
        rest = expr.substring(m[0].length);
    } else if ((m = expr.match(/^\$args\s*->\s*\{\s*['"]?(\w+)['"]?\s*\}/))) {
        contexts = findArgType(lines, line, m[1]);
        rest = expr.substring(m[0].length);
    } else if ((m = expr.match(/^\$(\w+)/))) {
        contexts = resolveVariable(file, lines, line, m[1], depth);
        rest = expr.substring(m[0].length);
    } else if ((m = expr.match(/^(\w+)\s*\(/)) && findSubRegion(file, m[1])) {
        return callContexts(findSubRegion(file, m[1]), depth);
    } else {
        const inner = expr.match(/\$\w+(?:\s*->\s*\w+)*/);
        if (!inner || inner.index === 0) return [];
        return resolveExpression(file, lines, line, exprColumn + inner.index, depth + 1);
    }

    rest = rest.replace(/^\s*\([^)]*\)/, '');
    for (;;) {
        const call = rest.match(/^\s*->\s*(?:\{\s*['"]?(\w+)['"]?\s*\}|(\w+)(?:\s*\([^)]*\))?)/);
        if (!call) break;
        const name = call[1] || call[2];
        contexts = contexts.flatMap(context => stepInto(context, name, depth + 1).next);
        rest = rest.substring(call[0].length);
    }
    return contexts;
}

function stepIntoClass(className, field, depth, visited = new Set()) {
    const file = resolveClassFilePath(className);
    if (!file || visited.has(file)) return { locations: [], next: [] };
    visited.add(file);
    const lines = xslate.readLines(file);

    const has = new RegExp(`^\\s*has\\s+['"]?${field}['"]?\\s*=>`);
    for (let i = 0; i < lines.length; i++) {
        if (!has.test(lines[i])) continue;
        let declaration = lines[i];
        for (let j = i + 1; j < Math.min(i + 6, lines.length) && !/\)\s*;/.test(declaration); j++) declaration += lines[j];
        const isa = declaration.match(/\bisa\s*=>\s*['"]([^'"]+)['"]/);
        const nextClass = isa ? classFromType(isa[1]) : null;
        return {
            locations: [{ file, line: i, character: lines[i].indexOf(field) }],
            next: nextClass ? [{ kind: 'class', className: nextClass }] : [],
        };
    }

    const listed = new RegExp(`(?:^\\s*has\\s+\\[|\\b(?:ro|rw|wo|lazy)\\s*=>\\s*\\[)\\s*qw\\s*[\\/(\\[{]([^\\/)\\]}]*)`);
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(listed);
        if (m && m[1].split(/\s+/).includes(field)) {
            return { locations: [{ file, line: i, character: lines[i].indexOf(field, m.index) }], next: [] };
        }
    }

    const sub = lines.findIndex(lineText => new RegExp(`^sub\\s+${field}\\b`).test(lineText));
    if (sub >= 0) {
        const region = findSubRegion(file, field);
        return { locations: [{ file, line: sub, character: lines[sub].indexOf(field) }], next: callContexts(region, depth) };
    }

    for (const lineText of lines) {
        const parent = lineText.match(/^\s*(?:use\s+(?:parent|base)\b|extends\b).*?['"]([\w:]+)['"]/);
        if (!parent) continue;
        const inherited = stepIntoClass(parent[1], field, depth, visited);
        if (inherited.locations.length > 0) return inherited;
    }
    return { locations: [], next: [] };
}

function stepInto(context, field, depth = 0) {
    if (context.kind === 'class') return stepIntoClass(context.className, field, depth);
    if (context.kind === 'table') return stepIntoTable(context, field);
    if (context.kind === 'query') return stepIntoQuery(context, field);
    if (context.kind === 'sql') return stepIntoSql(context, field);
    if (context.kind === 'assign') return stepIntoAssignments(context, field, depth);

    const key = xslate.hashKeyPattern(field);
    const locations = [];
    const next = [];
    for (let i = context.from; i <= context.to; i++) {
        const m = context.lines[i].match(key);
        if (!m) continue;
        locations.push({ file: context.file, line: i, character: context.lines[i].indexOf(field, m.index) });
        if (depth <= MAX_DEPTH) next.push(...resolveExpression(context.file, context.lines, i, m.index + m[0].length, depth + 1));
    }
    if (locations.length > 0 || depth > MAX_DEPTH) return { locations, next };

    for (const callee of xslate.findCalleeRegions(context)) {
        for (const calleeContext of callContexts(callee, depth + 1)) {
            const inner = stepInto(calleeContext, field, depth + 1);
            locations.push(...inner.locations);
            next.push(...inner.next);
        }
    }
    return { locations, next };
}

function rootContexts(templateFile, root, depth = 0) {
    const contexts = [];
    const key = xslate.hashKeyPattern(root);
    for (const passed of xslate.findPassedVariable(templateFile, root)) {
        const lines = xslate.readLines(passed.file);
        const m = lines[passed.line].match(key);
        if (!m) continue;
        const column = m.index + m[0].length;

        if (!xslate.isTemplateFile(passed.file)) {
            contexts.push(...resolveExpression(passed.file, lines, passed.line, column));
            continue;
        }

        if (depth > MAX_DEPTH) continue;
        const argument = lines[passed.line].substring(column).match(/^\s*\$(\w+)((?:\.\w+)*)/);
        if (!argument) continue;
        const parent = { uri: { fsPath: passed.file }, lineAt: n => ({ text: lines[n] }) };
        contexts.push(...resolveChain(parent, argument[1], argument[2].split('.').slice(1), passed.line, depth + 1).contexts);
    }
    return uniqueContexts(contexts);
}

function resolveChain(document, root, path, line, depth = 0) {
    const expanded = expandLocalRoot(document, root, path, line);
    if (!expanded) return { locations: [], contexts: [] };

    let contexts = rootContexts(document.uri.fsPath, expanded.root, depth);
    let locations = [];
    for (const field of expanded.path.filter(segment => !/^\d+$/.test(segment))) {
        const steps = contexts.map(context => stepInto(context, field));
        locations = steps.flatMap(step => step.locations);
        contexts = uniqueContexts(steps.flatMap(step => step.next));
    }
    return { locations, contexts };
}

function findFieldDefinition(document, root, path, line) {
    if (path.every(segment => /^\d+$/.test(segment))) return [];
    const { locations } = resolveChain(document, root, path, line);

    const seen = new Set();
    return locations.filter(found => {
        const id = `${found.file}:${found.line}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
    });
}

module.exports = { findFieldChainAt, findFieldDefinition };
