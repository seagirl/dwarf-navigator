const path = require('path');
const { completionItem } = require('../core/results');
const workspace = require('../core/workspace');
const xslate = require('../xslate');

class XslateCompletionProvider {
    provideCompletionItems(document, position) {
        const before = document.lineAt(position.line).text.substring(0, position.character);

        const templateRef = before.match(/\b(include|cascade)\b([^;}\n]*?)["']([^"']*)$/);
        if (templateRef && !(templateRef[1] === 'include' && templateRef[2].includes('{'))) {
            return this.completeTemplatePath(document, position, templateRef[3]);
        }

        if (/\|\s*\w*$/.test(before)) return this.completeFunction(document);

        return null;
    }

    completeTemplatePath(document, position, typed) {
        const range = {
            start: { line: position.line, character: position.character - typed.length },
            end: { line: position.line, character: position.character },
        };
        return xslate.listIncludeCandidates(document.uri.fsPath).map(({ name, distance }) => completionItem(name, 'file', {
            sortText: `${String(distance).padStart(2, '0')}${name}`,
            range,
        }));
    }

    completeFunction(document) {
        const items = [];
        const seen = new Set();
        const add = (name, detail) => {
            if (seen.has(name)) return;
            seen.add(name);
            items.push(completionItem(name, 'function', { detail }));
        };
        for (const name of xslate.listMacros(document.uri.fsPath, document.getText().split('\n'))) add(name, 'macro');
        for (const { name, file } of xslate.listRegisteredFunctions()) add(name, workspace.asRelativePath(file));
        return items;
    }
}

module.exports = XslateCompletionProvider;
