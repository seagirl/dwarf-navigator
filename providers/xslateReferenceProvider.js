const { location } = require('../core/results');
const xslate = require('../xslate');

class XslateReferenceProvider {
    provideReferences(document, position) {
        const lineText = document.lineAt(position.line).text;
        const name = xslate.findHashKeyAt(lineText, position.character);
        if (!name) return null;

        const usages = xslate.findTemplateUsages(document.uri.fsPath, position.line, name);
        return usages.length > 0 ? usages.map(u => location(u.file, u.line, u.character)) : null;
    }
}

module.exports = XslateReferenceProvider;
