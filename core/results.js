function location(file, line, character = 0) {
    return { file, line, character };
}

class MarkdownBuilder {
    constructor(value = '') {
        this.value = value;
    }

    appendMarkdown(text) {
        this.value += text;
        return this;
    }

    appendCodeblock(code, language = '') {
        this.value += '\n```' + language + '\n' + code + '\n```\n';
        return this;
    }

    toString() {
        return this.value;
    }
}

function hover(markdown) {
    return { markdown: markdown instanceof MarkdownBuilder ? markdown.value : String(markdown) };
}

function completionItem(label, kind, props = {}) {
    return { label, kind, ...props };
}

module.exports = { location, MarkdownBuilder, hover, completionItem };
