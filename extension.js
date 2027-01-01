/**
 * VSCode Extension: Dwarf DSL Model Navigator
 *
 * Dwarf DSL の model('Auth') から App::Model::Auth への
 * ジャンプ、ホバー情報、オートコンプリートを提供する VSCode 拡張機能
 */

const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const DwarfModelDefinitionProvider = require('./providers/definitionProvider');
const DwarfModelHoverProvider = require('./providers/hoverProvider');
const DwarfModelCompletionProvider = require('./providers/completionProvider');
const XslateDefinitionProvider = require('./providers/xslateDefinitionProvider');
const XslateHoverProvider = require('./providers/xslateHoverProvider');
const XslateCompletionProvider = require('./providers/xslateCompletionProvider');
const XslateReferenceProvider = require('./providers/xslateReferenceProvider');
const ctagsManager = require('./ctagsManager');
const workspace = require('./core/workspace');
const { DefinitionAdapter, ReferenceAdapter, HoverAdapter, CompletionAdapter } = require('./adapters/vscode');

const PERL_SELECTOR = { scheme: 'file', language: 'perl' };

function activate(context) {
    console.log('Dwarf Navigator is now active!');

    workspace.setWorkspace({
        rootPath: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null,
        getSetting: (key) => vscode.workspace.getConfiguration('dwarfNavigator').get(key),
    });

    context.subscriptions.push(
        vscode.languages.registerDefinitionProvider(PERL_SELECTOR, new DefinitionAdapter(new DwarfModelDefinitionProvider())),
        vscode.languages.registerHoverProvider(PERL_SELECTOR, new HoverAdapter(new DwarfModelHoverProvider())),
        vscode.languages.registerCompletionItemProvider(PERL_SELECTOR, new CompletionAdapter(new DwarfModelCompletionProvider()), "'", '"', '>'),
        vscode.languages.registerReferenceProvider(PERL_SELECTOR, new ReferenceAdapter(new XslateReferenceProvider()))
    );

    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (workspaceFolder) {
        const templateBasePath = workspace.getSetting('templateBasePath', 'app/tmpl');
        const templateSelector = { scheme: 'file', pattern: new vscode.RelativePattern(workspaceFolder, `${templateBasePath}/**`) };
        context.subscriptions.push(
            vscode.languages.registerDefinitionProvider(templateSelector, new DefinitionAdapter(new XslateDefinitionProvider())),
            vscode.languages.registerHoverProvider(templateSelector, new HoverAdapter(new XslateHoverProvider())),
            vscode.languages.registerCompletionItemProvider(templateSelector, new CompletionAdapter(new XslateCompletionProvider()), "'", '"', '|', '/')
        );
    }

    // ctags: 既存のタグファイルがあれば即ロード、なければ生成
    ctagsManager.initFromExistingTags();
    ctagsManager.generateTags();

    // Perl ファイル保存時にタグをインクリメンタル更新
    context.subscriptions.push(
        vscode.workspace.onDidSaveTextDocument((document) => {
            if (document.languageId === 'perl') {
                ctagsManager.generateTags(true, document.uri.fsPath);
            }
        })
    );

    const rootPath = workspace.getRootPath();
    if (rootPath && fs.existsSync(path.join(rootPath, workspace.getSetting('libBasePath', 'app/lib')))) {
        vscode.window.showInformationMessage('Dwarf Navigator activated!');
    }
}

function deactivate() {
    console.log('Dwarf Navigator deactivated');
}

module.exports = { activate, deactivate };
