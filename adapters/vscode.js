const vscode = require('vscode');

const COMPLETION_KINDS = {
    class: vscode.CompletionItemKind.Class,
    method: vscode.CompletionItemKind.Method,
    function: vscode.CompletionItemKind.Function,
    keyword: vscode.CompletionItemKind.Keyword,
    property: vscode.CompletionItemKind.Property,
    variable: vscode.CompletionItemKind.Variable,
    file: vscode.CompletionItemKind.File,
};

function toLocation(loc) {
    return new vscode.Location(vscode.Uri.file(loc.file), new vscode.Position(loc.line, loc.character));
}

function toDefinition(result) {
    if (!result) return null;
    return Array.isArray(result) ? result.map(toLocation) : toLocation(result);
}

function toHover(result) {
    if (!result) return null;
    return new vscode.Hover(new vscode.MarkdownString(result.markdown));
}

function toRange(range) {
    return new vscode.Range(range.start.line, range.start.character, range.end.line, range.end.character);
}

function toCompletionItem(item) {
    const ci = new vscode.CompletionItem(item.label, COMPLETION_KINDS[item.kind] ?? vscode.CompletionItemKind.Text);
    if (item.detail !== undefined) ci.detail = item.detail;
    if (item.documentation !== undefined) ci.documentation = new vscode.MarkdownString(item.documentation);
    if (item.insertText !== undefined) {
        ci.insertText = item.isSnippet ? new vscode.SnippetString(item.insertText) : item.insertText;
    }
    if (item.sortText !== undefined) ci.sortText = item.sortText;
    if (item.range) ci.range = toRange(item.range);
    return ci;
}

function toCompletionItems(result) {
    if (!result) return null;
    return result.map(toCompletionItem);
}

class DefinitionAdapter {
    constructor(provider) { this.provider = provider; }
    provideDefinition(document, position) {
        return toDefinition(this.provider.provideDefinition(document, position));
    }
}

class ReferenceAdapter {
    constructor(provider) { this.provider = provider; }
    provideReferences(document, position) {
        const result = this.provider.provideReferences(document, position);
        if (!result) return null;
        return (Array.isArray(result) ? result : [result]).map(toLocation);
    }
}

class HoverAdapter {
    constructor(provider) { this.provider = provider; }
    provideHover(document, position) {
        return toHover(this.provider.provideHover(document, position));
    }
}

class CompletionAdapter {
    constructor(provider) { this.provider = provider; }
    provideCompletionItems(document, position) {
        return toCompletionItems(this.provider.provideCompletionItems(document, position));
    }
}

module.exports = { DefinitionAdapter, ReferenceAdapter, HoverAdapter, CompletionAdapter, toDefinition, toHover, toCompletionItems };
