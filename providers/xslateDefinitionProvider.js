const { location } = require('../core/results');
const xslate = require('../xslate');

class XslateDefinitionProvider {
    provideDefinition(document, position) {
        const filePath = document.uri.fsPath;
        const lineText = document.lineAt(position.line).text;

        const ref = xslate.findTemplateReferenceAt(lineText, position.character);
        if (ref) {
            const target = xslate.resolveTemplatePath(filePath, ref.name);
            return target ? location(target, 0, 0) : null;
        }

        const wordRange = document.getWordRangeAtPosition(position, /\w+/);
        if (!wordRange) return null;

        const word = document.getText(wordRange);
        const before = lineText.substring(0, wordRange.start.character);
        const after = lineText.substring(wordRange.end.character);

        if (before.endsWith('$')) {
            const found = xslate.findVariableDeclaration(document, word, position.line);
            return found ? location(filePath, found.line, found.character) : null;
        }

        if (/\|\s*$/.test(before) || /^\s*\(/.test(after)) {
            const macro = xslate.findMacro(filePath, document.getText().split('\n'), word);
            if (macro) return location(macro.file, macro.line, macro.character);

            const registrations = xslate.findFunctionRegistrations(word);
            if (registrations.length > 0) {
                return registrations.map(r => location(r.file, r.line, r.character));
            }
        }

        return null;
    }
}

module.exports = XslateDefinitionProvider;
