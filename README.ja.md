# maya-cli

起動中の Autodesk Maya の commandPort に TCP で接続し、MEL / Python コードを実行して結果（戻り値・stdout・traceback）を受け取る CLI。

Claude Code / Codex などのコーディングエージェントが SKILL 経由で Maya を操作するために設計されていますが、単体の CLI としても使えます。ランタイム依存は Node.js (>= 18.11) のみです。

[English README](README.md)

## セットアップ

### 1. Maya 側: commandPort を開く

Maya のスクリプトエディタ（MEL タブ）で:

```mel
commandPort -name ":50007";
```

起動時に自動で開くには `userSetup.mel` に上記を追記するか、`userSetup.py` に:

```python
import maya.cmds as cmds

def _open_command_port():
    if not cmds.commandPort(":50007", q=True):
        cmds.commandPort(name=":50007")

cmds.evalDeferred(_open_command_port)
```

> Maya を複数起動する場合はインスタンスごとに別ポート（50007, 50008, ...）を開き、CLI 側で `--port` で指定してください。

### 2. CLI 側

#### Claude Code（plugin marketplace 経由・推奨）

```
/plugin marketplace add <このリポジトリのパスまたは URL>
/plugin install maya-cli@maya-tools
```

インストールすると SKILL とビルド済み CLI が導入され、エージェントが `maya-cli` スキルとして利用できるようになります。SKILL や CLI を更新した後は `claude plugin update maya-cli` で反映してください。

#### 単体 CLI として

```
npm install    # devDependencies のみ
npm run build  # plugin/dist/maya-cli.cjs を生成（リポジトリにコミット済み）
node plugin/dist/maya-cli.cjs --help
```

`npm install -g .` すれば `maya-cli` コマンドとして使えます。

#### Codex

[docs/AGENTS-snippet.md](docs/AGENTS-snippet.md) のブロックをプロジェクトの `AGENTS.md` に貼り付けてください。

## 使い方

```bash
# 疎通確認（Maya のバージョン・シーン名・PID が返る）
maya-cli ping -p 50007

# Python 実行（既定言語）
maya-cli exec -p 50007 "import maya.cmds as cmds; print(cmds.ls(sl=True))"

# 式は評価値が返る
maya-cli exec "1 + 1"          # → Result: 2

# MEL 実行
maya-cli exec --lang mel "about -version"

# 複数行スクリプトはファイルか stdin で
maya-cli exec --file script.py
echo "print('hello')" | maya-cli exec

# 機械可読な 1 行 JSON
maya-cli exec --json "print('hi')"

# 候補ポートを探索して分類（どの Maya がどのポートか判別）
maya-cli ports
```

ポートの優先順位: `--port` > 環境変数 `MAYA_CLI_PORT` > 既定値 `50007`。

### 終了コード

| code | 意味 |
|------|------|
| 0 | 成功 |
| 1 | Maya 内で実行エラー（traceback は stderr へ） |
| 2 | 接続拒否（Maya 不在 / ポート違い） |
| 3 | 接続できたが無応答（死んだリスナー / `-noreturn` ポート / Maya がビジー） |
| 4 | 使用法エラー |

`ports` は候補のどれも Maya の commandPort でなかった場合に exit 2 を返します（分類テーブル自体は出力されます）。

## 仕組み

- ユーザーコードは一時ファイル（UTF-8 の JSON）に書き出し、Maya へは固定長の小さなブートストラップだけを送ります。commandPort の `-bufferSize`（既定 4096 バイト、超過時は切り詰め実行の危険あり）の影響を受けません
- Maya 内では stdout / stderr をキャプチャし、結果を base64(JSON) の封筒にして返します。往復とも base64(UTF-8) なので、日本語のノード名・パス・traceback が文字コードの影響を受けずに往復します
- 応答はセンチネル（`MAYACLI1:`）で検出するため、`-echoOutput` ポートや警告行が混ざっても壊れません

### 制約

- Python の `print()` は返りますが、MEL の `print` / `cmds.warning()` はソケットに返りません（スクリプトエディタに出力されます）
- コードは Maya のメインスレッドで実行されます。長い処理は `--timeout <sec>`（既定 30 秒、`0` で無制限）を指定してください
- 対象は MEL sourceType の commandPort（Maya の既定）です

## セキュリティ

commandPort は**無認証のリモートコード実行**です。必ず `127.0.0.1`（既定）にバインドし、`commandPort -name "0.0.0.0:..."` のように外部へ公開しないでください。

## 開発

```bash
npm install
npm run typecheck
npm test          # node:test + fake commandPort サーバ（Maya 不要）
npm run build     # esbuild → plugin/dist/maya-cli.cjs（コミット対象）
```

### プロジェクト構成

```
.claude-plugin/marketplace.json   # このリポジトリを marketplace として公開
plugin/                           # Claude Code プラグイン
├── .claude-plugin/plugin.json
├── skills/maya-cli/SKILL.md      # エージェント向けの使い方・運用ルール
└── dist/maya-cli.cjs             # ビルド済み単一ファイル CLI（コミット対象）
src/                              # TypeScript ソース
├── index.ts                      # CLI エントリ・引数解析・終了コード
├── client.ts                     # TCP 通信・タイムアウト・エラー分類
├── protocol.ts                   # ブートストラップ生成・応答パーサ（中核）
└── commands/                     # exec / ping / ports
test/                             # 単体テスト（fake commandPort サーバ）
docs/AGENTS-snippet.md            # Codex の AGENTS.md 用スニペット
```

`src/` を変更したら `npm run build` でバンドルを再生成し、`plugin/dist/maya-cli.cjs` も一緒にコミットしてください。
