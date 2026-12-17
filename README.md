# 搶答知識題（quiz-battle-game）

- **多人版**（網站首頁 `index.html`）：開房間、傳連結或房號給朋友，最多 8 人即時搶答。
- **單人版**：`qiang-da-zhi-shi-ti-you-xi-dan-ren-ban.html`（含道具卡），大廳底部有連結。

## 多人版怎麼運作
- 純靜態網頁，放在 GitHub Pages。
- 即時連線用 Supabase Realtime（免費方案）：Broadcast 傳遊戲事件、Presence 管玩家名單和大廳房間列表。不用資料庫表格。
- 房主的瀏覽器當裁判：決定誰先搶到（比各自「看到題目到按下」的反應時間）、計時、計分，再把狀態廣播給所有人。
- 房主離開時，由最早進房的玩家自動接手；遊戲中的題目作廢，從下一題繼續。
- 前端只放 Supabase 的 publishable（公開）金鑰，沒有任何機密金鑰。

## 測試用網址參數
- `?debug=1`：在 `window.__qb` 露出狀態，給自動測試用。
- `?dice=first` / `?dice=all`（房主網址上）：第一題 / 每題都是指定題。

## 授權與來源
- 題目：[Open Trivia Database](https://opentdb.com/)，CC BY-SA 4.0，已翻譯為繁體中文，每題保留英文原文。詳見 CREDITS.md。
