# Codex 向け AGENTS.md スニペット

Codex（または SKILL 機構を持たないエージェント）から maya-cli を使わせる場合、
プロジェクトの `AGENTS.md` に以下のブロックを貼り付けてください。
`<REPO>` はこのリポジトリの絶対パス（例: `C:/Users/you/dev/maya-cli`）に置き換えます。

```markdown
## Maya 操作 (maya-cli)

起動中の Autodesk Maya に対して MEL / Python を実行できる CLI がある。

- 呼び出し: `node <REPO>/plugin/dist/maya-cli.cjs <command>`
- ポート: `--port`/`-p` > 環境変数 MAYA_CLI_PORT > 既定 50007。
  Maya が複数起動している場合はユーザーにどのポートを使うか確認する。
- 最初に必ず `ping` で疎通確認する: `node <REPO>/plugin/dist/maya-cli.cjs ping -p 50007`
- 失敗したら `ports` で候補（50007,4434,4435,7001）を探索。どれも応答しなければ
  ユーザーに Maya の Script Editor (MEL) で `commandPort -name ":50007";` を実行してもらう。
  ポートが開いているのに無応答なら、Maya がアイドルで処理が滞留している可能性があるので
  まずユーザーに Maya のウィンドウを一度クリックしてもらって再試行。ダメなら
  `commandPort -cl -name ":50007"; commandPort -name ":50007";` で開き直し。
- 実行例:
  - `node <REPO>/plugin/dist/maya-cli.cjs exec -p 50007 "import maya.cmds as cmds; print(cmds.ls(sl=True))"`
  - MEL: `... exec --lang mel "about -version"`
  - 複数行はファイル経由: `... exec --file script.py`
  - 機械可読: `... exec --json "..."` → `{ok, result, stdout, stderr, traceback, ...}` の1行 JSON
- 終了コード: 0=成功 / 1=Maya内エラー(traceback は stderr) / 2=接続拒否 / 3=接続できたが無応答 / 4=使用法エラー
- 注意:
  - Python の print() は返るが、MEL の print / cmds.warning はソケットに返らない（Script Editor に出る）
  - コードは Maya のメインスレッドで実行される。ブロッキングコード禁止。長い処理は `--timeout <sec>`（既定30秒）
  - 名前空間は毎回新規。毎回 import を書く
  - Maya の状態は呼び出しの間に変わりうる（ユーザーが並行作業中）。ノード操作前に cmds.objExists で存在確認
  - 引用符や複数行を含むコードは PowerShell/cmd のクォートで壊れやすいので --file か stdin で渡す
  - json.dumps で日本語を返すときは ensure_ascii=False
  - シーンを変更する操作はユーザーの指示がある場合のみ。file 系（保存/オープン/新規）は必ず確認
```
