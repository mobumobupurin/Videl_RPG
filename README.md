# Videl_RPG

スタミナ制・主導権バトルの個人制作プロトタイプ。

- HPなし。通常攻撃・強攻撃・防御・回避・組み技でスタミナが変動します。
- スタミナ0でも行動可能。スタミナが少ないほど行動成功率が下がります。
- ダウン中は立ち上がるか身を守る、組み技中は脱出か身を守るを選択。
- スタミナ0で復帰に3回失敗すると戦闘不能。いつでも降参可能。
- 主導権を持つ側から行動。攻撃成功・回避などで主導権が変動します。
- イラストは assets/images/arena.jpg と videl_calm.png / videl_struggle.png / videl_pinch.png / videl_held.png / videl_down.png（任意の差し替え用）。
- 音声は assets/voices/ と js/voices.js。
- 数値調整は js/battle.js の CFG。

index.html を開いてプレイしてください。
