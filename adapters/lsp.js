const { pathToFileURL, fileURLToPath } = require('url');

const COMPLETION_KINDS = {
    text: 1,
    file: 17,
    method: 2,
    function: 3,
    field: 5,
    variable: 6,
    class: 7,
    property: 10,
    keyword: 14,
};

const INSERT_TEXT_FORMAT_SNIPPET = 2;

function toUri(fsPath) {
    return pathToFileURL(fsPath).toString();
}

function toFsPath(uri) {
    return fileURLToPath(uri);
}

function toRange(range) {
    return {
        start: { line: range.start.line, character: range.start.character },
        end: { line: range.end.line, character: range.end.character },
    };
}

function toLocation(loc) {
    const position = { line: loc.line, character: loc.character };
    return { uri: toUri(loc.file), range: { start: position, end: position } };
}

function toDefinition(result) {
    if (!result) return null;
    return Array.isArray(result) ? result.map(toLocation) : toLocation(result);
}

function toReferences(result) {
    if (!result) return null;
    return (Array.isArray(result) ? result : [result]).map(toLocation);
}

function toHover(result) {
    if (!result) return null;
    return { contents: { kind: 'markdown', value: result.markdown } };
}

function toCompletionItem(item) {
    const ci = { label: item.label, kind: COMPLETION_KINDS[item.kind] ?? COMPLETION_KINDS.text };
    if (item.detail !== undefined) ci.detail = item.detail;
    if (item.documentation !== undefined) ci.documentation = { kind: 'markdown', value: item.documentation };
    if (item.sortText !== undefined) ci.sortText = item.sortText;
    if (item.range) {
        ci.textEdit = { range: toRange(item.range), newText: item.insertText ?? item.label };
    } else if (item.insertText !== undefined) {
        ci.insertText = item.insertText;
    }
    if (item.isSnippet) ci.insertTextFormat = INSERT_TEXT_FORMAT_SNIPPET;
    return ci;
}

function toCompletionItems(result) {
    if (!result) return null;
    return result.map(toCompletionItem);
}

module.exports = { toUri, toFsPath, toDefinition, toReferences, toHover, toCompletionItems };
