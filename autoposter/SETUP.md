# Connect 50 State Wire

About 5 minutes, once. Never send these keys to anyone, or paste them in a chat.
The Meta app **Auto Publish** is already live and has the right permissions, so there is no app to create.

## 1. Connect Facebook

Double-click `connect-facebook.cmd`. It opens each page you need and tells you what to copy:

1. **Token:** choose **Generate Access Token**, tick only **50 State Wire**, and copy the token.
2. **App secret:** choose **Show** next to App secret and copy it.
3. **GitHub:** name the secret `FB_PAGES`, press Ctrl+V, and choose **Add secret**.

The next scheduled run posts for real.

## 2. Add AI summaries (free)

1. Open <https://aistudio.google.com/apikey> and create a key in a project **without billing**, so it can never charge you.
2. Save it at <https://github.com/kavikeshwera/wm/settings/secrets/actions/new> with the name `GEMINI_API_KEY`.

## If posting stops

GitHub emails you when a run fails. If the log says Facebook rejected the token, repeat step 1.
This can happen when you change your Facebook password, or about every 60 to 90 days when Facebook wants access renewed.
