# Dwarf Navigator - インストールガイド

## VSCode

### Marketplace からインストール (推奨)

1. 拡張機能ビュー (`Cmd/Ctrl + Shift + X`) で "Dwarf DSL Navigator" を検索してインストール
2. もしくはコマンドラインから
   ```bash
   code --install-extension s2factory.dwarf-navigator
   ```

### チェックアウトしたソースから使う

1. コマンドパレット (`Cmd/Ctrl + Shift + P`) で `Developer: Install Extension from Location...` を実行
2. チェックアウトしたディレクトリ (`/path/to/dwarf-navigator`) を選択
3. `Developer: Reload Window` でリロード

ソースを編集したら `Developer: Reload Window` で反映されます。

### 動作確認

1. 拡張機能ビューの一覧に "Dwarf DSL Navigator" が表示される
2. Dwarf プロジェクトの `.pm` ファイルで `model('Auth')` の `'Auth'` 上で `F12` を押すと `lib/App/Model/Auth.pm` にジャンプする
3. `app/tmpl` 配下のテンプレートで `: include "..."` の文字列上で `F12` を押すとそのテンプレートが開く

## Helix (LSP サーバー)

1. npm でインストール
   ```bash
   npm install -g dwarf-navigator
   ```
   `dwarf-navigator-lsp` コマンドが入ります。Node.js 18 以上が必要です。

2. `~/.config/helix/languages.toml` に追記
   ```toml
   [language-server.dwarf-navigator]
   command = "dwarf-navigator-lsp"
   args = ["--stdio"]
   config = { dwarfNavigator = { appPrefix = "App", libBasePath = "app/lib" } }

   [[language]]
   name = "perl"
   language-servers = [
     "dwarf-navigator",
     { name = "perlnavigator", except-features = ["goto-definition", "goto-declaration", "goto-type-definition", "goto-implementation"] },
   ]
   ```
   `config` のキーは VSCode の設定と同じです (`appPrefix`, `libBasePath`, `templateBasePath`, `ctags.*`)。`libBasePath` はプロジェクトルートからの相対パスです。
   Perl Navigator を併用する場合は、定義ジャンプの候補が重複しないよう `except-features` で Perl Navigator から goto 系を外します (診断・フォーマット・補完はそのまま使えます)。

   Xslate テンプレートでも使う場合は次も追記します。`.txt` はパスの glob で専用の言語を定義し (`tmpl` の部分はテンプレートディレクトリに合わせる)、`.html` はシンタックスハイライトを保つため組み込みの `html` 言語に定義ジャンプだけを足します。`language-servers` は既定を上書きするので、もとの HTML 用サーバー (`hx --health html` で確認) も並べます。
   ```toml
   [[language]]
   name = "xslate"
   scope = "text.xslate"
   file-types = [{ glob = "**/tmpl/**/*.txt" }]
   language-servers = ["dwarf-navigator"]

   [[language]]
   name = "html"
   language-servers = [
     "vscode-html-language-server",
     "superhtml",
     { name = "dwarf-navigator", only-features = ["goto-definition"] },
   ]
   ```

3. プロジェクトルートで `hx` を起動し、`.pm` ファイルを開く

4. 動作確認
   - `model('Auth')` の `'Auth'` 上で `gd` → `lib/App/Model/Auth.pm` にジャンプ
   - `space + k` でホバー情報が表示される
   - テンプレートで `: include "..."` の文字列上で `gd` → そのテンプレートが開く
   - テンプレートに渡しているハッシュキー (`state => $state`) の上で `gr` → 使っているテンプレートの行が出る
   - `hx --health perl` で `dwarf-navigator` が検出されている

チェックアウトしたソースから使う場合は、ルートで `npm install` した上で `command = "node"`, `args = ["/path/to/dwarf-navigator/server/server.js", "--stdio"]` と書きます。

ログは `hx -v` で起動し `~/.cache/helix/helix.log` を参照してください。サーバー側の `console.error` 出力も同じログに流れます。

## トラブルシューティング

### 拡張機能が表示されない (VSCode)

- VSCode を完全に再起動 (すべてのウィンドウを閉じて起動)
- `Help → Toggle Developer Tools` の Console タブでエラーを確認

### Go to Definition が動作しない

1. **カーソル位置を確認**
   - `model('Auth')` の `'Auth'` の部分にカーソルがあることを確認
   - 文字列リテラルの外側ではジャンプできません

2. **ファイルパスを確認**
   - `lib/App/Model/Auth.pm` が実際に存在するか
   - 設定 `dwarfNavigator.libBasePath` がプロジェクトルートからの相対パスとして正しいか

3. **Perl Navigator との重複・競合**
   - VSCode は複数の拡張が返した定義をまとめて表示します。Perl Navigator が別の場所を返している場合は候補として並びます。dwarf-navigator が解決できた箇所では dwarf-navigator の候補が正しい方です
   - Helix で同じ場所の候補が 2 つ出る場合は、Perl Navigator から goto 系が外れていません。`languages.toml` の `except-features` を確認してください (README「Perl Navigator との共存」参照)

### ctags の定義ジャンプが古い場所を指す

タグファイル (既定 `.vstags`、プロジェクトルート直下) を削除して再起動すると全体を再生成します。保存したファイルは自動で増分更新されますが、エディタ外で作ったファイルは再生成まで反映されません。

## アンインストール

- VSCode: 拡張機能ビューから "Dwarf DSL Navigator" をアンインストール
- Helix: `npm uninstall -g dwarf-navigator` し、`languages.toml` の設定を削除

## 開発者向け情報

- VSCode: ソースを編集して `Developer: Reload Window`。デバッグ出力は `Help → Toggle Developer Tools → Console`
- LSP: ルートで `npm install` し、`node server/server.js --stdio` に JSON-RPC を流して確認。`console.log` は stderr に向けてあるので stdout の通信を壊しません
- vsix のローカルビルド: `./build-vsix.sh`。Marketplace 公開は `npx @vscode/vsce publish --no-dependencies` (LSP 用の依存を vsix に同梱しない)
- npm 公開: `npm publish` (`files` で同梱対象を管理)
