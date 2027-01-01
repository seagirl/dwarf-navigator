# dwarf-navigator VSCode 拡張 / LSP サーバー (v0.13.0)

Dwarf DSL 向けの VSCode 拡張機能。定義ジャンプ・ホバー情報・オートコンプリートを提供。Xslate テンプレートは定義ジャンプ・ホバー・補完、Perl 側からはテンプレートの参照検索。同じロジックを `server/server.js` から LSP サーバーとしても提供する (Helix 等向け)。

## ファイル構成

| ファイル | 役割 |
|---|---|
| `extension.js` | VSCode エントリポイント。`core/workspace` にルートと設定を流し込み、`adapters/vscode` 経由で3つのプロバイダーを登録。トリガー文字: `'`, `"`, `>` |
| `server/server.js` | LSP エントリポイント (stdio)。`vscode-languageserver` で同期した本文から `core/document` のシムを組み、`adapters/lsp` 経由でプロバイダーを呼ぶ。`#!/usr/bin/env node` 付きで npm の `bin` (`dwarf-navigator-lsp`) になる |
| `core/workspace.js` | ワークスペースルート・設定・`asRelativePath` の保持。エディタ非依存 |
| `core/document.js` | TextDocument シム。`getText` / `lineAt` / `getWordRangeAtPosition` (VSCode の既定 wordPattern を再現) |
| `core/results.js` | プロバイダーが返す素のデータ型 (`location`, `MarkdownBuilder`, `hover`, `completionItem`) |
| `adapters/vscode.js` | 素のデータ → `vscode.Location` / `Hover` / `CompletionItem` |
| `adapters/lsp.js` | 素のデータ → LSP の Location / Hover / CompletionItem (`textEdit`, `insertTextFormat`) |
| `ctagsManager.js` | ctags の生成・読み込み・検索。設定とルートは `core/workspace` から取る |
| `constants.js` | DSL キーワード定義 (67個+)、クラス/型マッピング (`DSL_RETURN_TYPE_MAP`, `DSL_CLASS_FUNCTION_MAP`) |
| `utils.js` | コアロジック (約600行)。クラス解決、メソッド抽出、args パース、プラグイン検出 |
| `providers/definitionProvider.js` | 定義ジャンプ。先頭でテンプレートを指す文字列リテラル (`xslate.findTemplatesByName`) を試し、続いて 6パターン: DSLメソッド/DSLキーワードメソッド/self/DSLクラス/DSLキーワード/Validator。`vscode` を require せず素のデータを返す |
| `xslate.js` | Xslate (Kolon) テンプレートの解決。テンプレート判定 (`templateBasePath` 配下)、`include` / `cascade` の解決 (祖先ディレクトリをさかのぼる)、マクロ・`function` 登録行・変数宣言の探索、Perl 側の文字列からのテンプレート検索 (ルート直下 → 末尾一致)、宣言の無い変数の渡し元探索 (`findPassedVariable`: include 引数 → 参照元 Perl ファイルの同じ sub と親クラスを含む `will_render` → ファイル全体)。親クラスの解決に `utils.resolveClassFilePath` を使う |
| `providers/xslateDefinitionProvider.js` | テンプレート用の定義ジャンプ。include/cascade → 変数 (宣言 → 渡し元) → マクロ/関数の順に試す |
| `xslateFields.js` | テンプレートのフィールド参照 (`$x.a.b`) の解決。渡し元の行から値の式をたどる (ハッシュリテラルの範囲、`self->m` / DSL `->m` の sub 本体、変数の代入、`args` の型文字列)。文脈は 6 種類 (「クエリ」= `search_by_sql($query->sql)` の `$query` の文全体、「SQL」= その中のサブクエリの括弧範囲。括弧の深さが最も浅い一致を採る) を含む: 「クラス」(`has` / `sub` を探し `isa` で次へ)、「範囲」(ハッシュキーを探し右辺を次へ)、「テーブル」(`db->single('t')` → `App::DB::Schema` のカラム)、「代入」(`$v->{key} =` の行)。メソッド呼び出しは `return` をたどり、型 (クラス・テーブル) が分かったら sub 本体は候補から外す |
| `providers/xslateHoverProvider.js` | テンプレートのホバー。定義ジャンプの結果の行をそのまま表示 |
| `providers/xslateCompletionProvider.js` | テンプレートの補完。`include` / `cascade` のパス、`|` の後の関数とマクロ |
| `providers/xslateReferenceProvider.js` | Perl 側のハッシュキーからテンプレートの使用箇所を探す (`findPassedVariable` の逆引き) |
| `providers/hoverProvider.js` | ホバー情報。メソッドシグネチャと引数表示。`{ markdown }` を返す |
| `providers/completionProvider.js` | オートコンプリート。4パターン: DSLメソッド/DSLキーワードメソッド/クラス名/DSLキーワード。kind は文字列、snippet は `isSnippet` |

## 拡張機能の設定

```json
{
  "dwarfNavigator.modelPrefix": "App::Model::",
  "dwarfNavigator.libBasePath": "app/lib",
  "dwarfNavigator.templateBasePath": "app/tmpl"
}
```

## 開発時の注意

- providers / utils / ctagsManager / core は `vscode` を require しない。エディタ依存は `extension.js` と `adapters/` にだけ置く
- document は `getText(range?)` / `lineAt(n).text` / `getWordRangeAtPosition(pos, regex?)` / `uri.fsPath` だけを使う (VSCode の TextDocument と `core/document.js` の両方が満たす)
- VSCode 無しの動作確認は bun/node で `core/workspace.setWorkspace` → providers を直接呼ぶ。LSP は `node server/server.js --stdio` に JSON-RPC を流す
- パッケージはルート 1 つ。LSP 用の依存 (`vscode-languageserver`, `vscode-languageserver-textdocument`) はルートの `dependencies`。ロックファイルは置かない
- npm と vsix に入るものは `package.json` の `files` で管理 (`CLAUDE.md` / `build-vsix.sh` / `node_modules` は入れない)。vsce は `.vscodeignore` と `files` を併用できないので `.vscodeignore` は置かない。Marketplace 公開は `vsce publish --no-dependencies` (LSP 用の依存を vsix に同梱しない)
- `build-vsix.sh` はローカル確認用。`core` と `adapters` をコピーする
- ライセンスは Dwarf 本体と同じ Perl ライセンス (`(Artistic-1.0-Perl OR GPL-1.0-or-later)`)。`LICENSE` は perlartistic / perlgpl の原文から生成

- 対象言語は Perl (`.pm`, `.pl`)。テンプレートは languageId や拡張子でなく `templateBasePath` 配下かどうかで判定する (VSCode は `RelativePattern`、LSP は `xslate.isTemplateFile`)
- VSCode の起動条件は perl / plaintext / html。Dwarf と無関係なワークスペースでも起動するので、ctags の生成と起動通知は `libBasePath` のディレクトリがあるときだけ行う
- `args { ... }` ブロックの解析で引数情報を抽出する仕組み (Data::Validator 形式)
- プラグインメソッド対応: `__PACKAGE__->load_plugin('Name')` を検出して解決
- 継承チェーン: `use parent`, `use base`, `extends` を再帰的に辿る
- クラスファイル検索パス: `app/lib` と `app/local/lib/perl5`
- `xslate.js` はファイル内容を mtime で、ファイル一覧と include の逆引きを 2 秒の TTL でキャッシュする。テンプレートは未保存のバッファでなくディスクの内容を読む (開いているファイル自身だけバッファを使う)
- 循環参照防止に `visited` Set を使用
- `Dwarf::Accessor` の `ro` / `rw` アクセサもメソッド定義として認識

## 新しい DSL キーワードの追加手順

1. `constants.js` の `DWARF_DSL_KEYWORDS` 配列にエントリを追加
2. `returnType` を指定すると `DSL_RETURN_TYPE_MAP` に自動登録される
3. 型マップに登録されると、補完・ホバー・定義ジャンプが自動的に動作する
4. `package.json` のバージョンを更新
5. `README.md` のバージョン履歴に差分を記載

## コミュニケーション方針

- コード変更後は、把握した内容や変更内容のサマリーを必ず伝える
- README への差分記載を忘れない
