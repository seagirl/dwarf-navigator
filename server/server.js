#!/usr/bin/env node
const path = require('path');
const {
    createConnection,
    ProposedFeatures,
    TextDocuments,
    TextDocumentSyncKind,
} = require('vscode-languageserver/node');
const { TextDocument: SyncedDocument } = require('vscode-languageserver-textdocument');

console.log = (...args) => console.error(...args);

const workspace = require('../core/workspace');
const { TextDocument } = require('../core/document');
const lsp = require('../adapters/lsp');
const ctagsManager = require('../ctagsManager');
const DwarfModelDefinitionProvider = require('../providers/definitionProvider');
const DwarfModelHoverProvider = require('../providers/hoverProvider');
const DwarfModelCompletionProvider = require('../providers/completionProvider');
const XslateDefinitionProvider = require('../providers/xslateDefinitionProvider');
const XslateHoverProvider = require('../providers/xslateHoverProvider');
const XslateCompletionProvider = require('../providers/xslateCompletionProvider');
const XslateReferenceProvider = require('../providers/xslateReferenceProvider');
const xslate = require('../xslate');

const SECTION = 'dwarfNavigator';
const PERL_EXTENSIONS = new Set(['.pm', '.pl', '.t', '.psgi']);

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(SyncedDocument);

let settings = {};
let supportsConfigurationRequest = false;

function unwrapSettings(raw) {
    if (!raw || typeof raw !== 'object') return {};
    return raw[SECTION] && typeof raw[SECTION] === 'object' ? raw[SECTION] : raw;
}

function readSetting(key) {
    if (Object.prototype.hasOwnProperty.call(settings, key)) return settings[key];
    let node = settings;
    for (const part of key.split('.')) {
        if (!node || typeof node !== 'object' || !(part in node)) return undefined;
        node = node[part];
    }
    return node;
}

function isPerlDocument(doc) {
    if (doc.languageId === 'perl') return true;
    return PERL_EXTENSIONS.has(path.extname(lsp.toFsPath(doc.uri)).toLowerCase());
}

function toTemplateDocument(uri) {
    const synced = documents.get(uri);
    if (!synced) return null;
    const fsPath = lsp.toFsPath(uri);
    if (!xslate.isTemplateFile(fsPath)) return null;
    return new TextDocument(fsPath, synced.getText(), synced.languageId);
}

function toCoreDocument(uri) {
    const synced = documents.get(uri);
    if (!synced || !isPerlDocument(synced)) return null;
    return new TextDocument(lsp.toFsPath(uri), synced.getText(), synced.languageId);
}

async function refreshSettings() {
    if (!supportsConfigurationRequest) return;
    try {
        const fetched = await connection.workspace.getConfiguration({ section: SECTION });
        if (fetched && typeof fetched === 'object') settings = unwrapSettings(fetched);
    } catch (error) {
        connection.console.warn(`workspace/configuration failed: ${error.message}`);
    }
}

const definitionProvider = new DwarfModelDefinitionProvider();
const hoverProvider = new DwarfModelHoverProvider();
const completionProvider = new DwarfModelCompletionProvider();
const xslateDefinitionProvider = new XslateDefinitionProvider();
const xslateHoverProvider = new XslateHoverProvider();
const xslateCompletionProvider = new XslateCompletionProvider();
const xslateReferenceProvider = new XslateReferenceProvider();

connection.onInitialize((params) => {
    const folder = params.workspaceFolders?.[0]?.uri ?? params.rootUri ?? null;
    const rootPath = folder ? lsp.toFsPath(folder) : (params.rootPath ?? null);
    settings = unwrapSettings(params.initializationOptions);
    supportsConfigurationRequest = Boolean(params.capabilities?.workspace?.configuration);

    workspace.setWorkspace({ rootPath, getSetting: readSetting });

    return {
        capabilities: {
            textDocumentSync: {
                openClose: true,
                change: TextDocumentSyncKind.Incremental,
                save: true,
            },
            definitionProvider: true,
            referencesProvider: true,
            hoverProvider: true,
            completionProvider: { triggerCharacters: ["'", '"', '>', '|', '/'] },
        },
        serverInfo: { name: 'dwarf-navigator', version: require('../package.json').version },
    };
});

connection.onInitialized(async () => {
    await refreshSettings();
    ctagsManager.initFromExistingTags();
    ctagsManager.generateTags();
});

connection.onDidChangeConfiguration((change) => {
    if (change.settings && typeof change.settings === 'object') {
        settings = unwrapSettings(change.settings);
    }
    refreshSettings();
});

connection.onDefinition((params) => {
    const template = toTemplateDocument(params.textDocument.uri);
    if (template) return lsp.toDefinition(xslateDefinitionProvider.provideDefinition(template, params.position));
    const doc = toCoreDocument(params.textDocument.uri);
    if (!doc) return null;
    return lsp.toDefinition(definitionProvider.provideDefinition(doc, params.position));
});

connection.onReferences((params) => {
    if (toTemplateDocument(params.textDocument.uri)) return null;
    const doc = toCoreDocument(params.textDocument.uri);
    if (!doc) return null;
    return lsp.toReferences(xslateReferenceProvider.provideReferences(doc, params.position));
});

connection.onHover((params) => {
    const hoverTemplate = toTemplateDocument(params.textDocument.uri);
    if (hoverTemplate) return lsp.toHover(xslateHoverProvider.provideHover(hoverTemplate, params.position));
    const doc = toCoreDocument(params.textDocument.uri);
    if (!doc) return null;
    return lsp.toHover(hoverProvider.provideHover(doc, params.position));
});

connection.onCompletion((params) => {
    const completionTemplate = toTemplateDocument(params.textDocument.uri);
    if (completionTemplate) return lsp.toCompletionItems(xslateCompletionProvider.provideCompletionItems(completionTemplate, params.position));
    const doc = toCoreDocument(params.textDocument.uri);
    if (!doc) return null;
    return lsp.toCompletionItems(completionProvider.provideCompletionItems(doc, params.position));
});

documents.onDidSave((event) => {
    if (!isPerlDocument(event.document)) return;
    ctagsManager.generateTags(true, lsp.toFsPath(event.document.uri));
});

documents.listen(connection);
connection.listen();
