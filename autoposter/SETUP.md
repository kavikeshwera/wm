# Connect Facebook

About 15 minutes, once. Never send these keys to anyone, or paste them in a chat.

## 1. Create the Facebook app

1. Sign in at <https://developers.facebook.com/apps> with the account that manages your Page. Choose **Create App**.
2. Pick the use case **Manage everything on your Page**.
3. Add these permissions: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`.
4. In **App settings, Basic**, fill in the privacy policy URL, terms URL, data deletion URL and category. Your own website's privacy page works.
5. Choose **Publish**. If you skip this, only you can see the posts.
6. Stay on **App settings, Basic**. You need the **App ID** and **App secret** in step 3.

If Facebook asks for App Review, stop and read what it wants. It is normally not needed for a Page you manage yourself.

## 2. Get a temporary token

1. Open <https://developers.facebook.com/tools/explorer> and select your new app.
2. Choose **User Token** and add the same 3 permissions.
3. Choose **Generate Access Token**, and tick only the news Page. Copy the token.

## 3. Run the helper

Double-click `connect-facebook.cmd`. Paste the App ID, App secret and token, then choose your Page.
It copies the finished secret and opens GitHub. Save it with the name `FB_PAGES`.

The next scheduled run posts for real.

## 4. Add AI summaries (free)

1. Open <https://aistudio.google.com/apikey> and create a key in a project **without billing**, so it can never charge you.
2. Save it at <https://github.com/kavikeshwera/wm/settings/secrets/actions/new> with the name `GEMINI_API_KEY`.

## If posting stops

GitHub emails you when a run fails. If the log says Facebook rejected the token, repeat steps 2 and 3.
This can happen when you change your Facebook password, or about every 60 to 90 days when Facebook wants access renewed.
