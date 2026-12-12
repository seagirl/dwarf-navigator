const USUAL_WORD_SEPARATORS = '`~!@#$%^&*()-=+[{]}\\|;:\'",.<>/?';

function createWordRegExp() {
    let source = '(-?\\d*\\.\\d\\w*)|([^';
    for (const sep of USUAL_WORD_SEPARATORS) {
        source += '\\' + sep;
    }
    source += '\\s]+)';
    return new RegExp(source, 'g');
}

const DEFAULT_WORD_REGEXP = createWordRegExp();

class TextDocument {
    constructor(fsPath, text, languageId = 'perl') {
        this.uri = { fsPath };
        this.languageId = languageId;
        this.setText(text);
    }

    setText(text) {
        this._text = text;
        this._lines = text.split(/\r\n|\r|\n/);
    }

    get lineCount() {
        return this._lines.length;
    }

    lineAt(line) {
        const text = this._lines[line] ?? '';
        return { lineNumber: line, text };
    }

    getText(range) {
        if (!range) return this._text;
        const { start, end } = range;
        if (start.line === end.line) {
            return this.lineAt(start.line).text.substring(start.character, end.character);
        }
        const parts = [this.lineAt(start.line).text.substring(start.character)];
        for (let i = start.line + 1; i < end.line; i++) {
            parts.push(this.lineAt(i).text);
        }
        parts.push(this.lineAt(end.line).text.substring(0, end.character));
        return parts.join('\n');
    }

    getWordRangeAtPosition(position, regex) {
        const text = this.lineAt(position.line).text;
        const pos = position.character;
        const source = regex ? new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g') : new RegExp(DEFAULT_WORD_REGEXP.source, 'g');
        source.lastIndex = 0;
        let match;
        while ((match = source.exec(text)) !== null) {
            if (match[0].length === 0) {
                source.lastIndex++;
                continue;
            }
            const start = match.index;
            const end = start + match[0].length;
            if (start <= pos && end >= pos) {
                return {
                    start: { line: position.line, character: start },
                    end: { line: position.line, character: end },
                };
            }
            if (start > pos) break;
        }
        return undefined;
    }
}

module.exports = { TextDocument, DEFAULT_WORD_REGEXP };
