const { MarkdownBuilder, hover } = require('../core/results');
const workspace = require('../core/workspace');
const xslate = require('../xslate');
const XslateDefinitionProvider = require('./xslateDefinitionProvider');

const MAX_ENTRIES = 5;

class XslateHoverProvider {
    constructor() {
        this.definitionProvider = new XslateDefinitionProvider();
    }

    provideHover(document, position) {
        const result = this.definitionProvider.provideDefinition(document, position);
        if (!result) return null;
        const locations = Array.isArray(result) ? result : [result];
        if (locations.length === 0) return null;

        const md = new MarkdownBuilder();
        for (const found of locations.slice(0, MAX_ENTRIES)) {
            const relativePath = workspace.asRelativePath(found.file);
            if (found.line === 0 && found.character === 0) {
                md.appendMarkdown(`\`${relativePath}\`\n\n`);
                continue;
            }
            const text = (xslate.readLines(found.file)[found.line] || '').trim();
            md.appendMarkdown(`\`${relativePath}:${found.line + 1}\`\n`);
            md.appendCodeblock(text, found.file.endsWith('.pm') ? 'perl' : '');
        }
        if (locations.length > MAX_ENTRIES) {
            md.appendMarkdown(`\n… +${locations.length - MAX_ENTRIES}\n`);
        }
        return hover(md);
    }
}

module.exports = XslateHoverProvider;
