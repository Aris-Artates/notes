# Sotto

A local-first Markdown notes app with sync, shared groups, and a voice composer that turns speech into titles, headers, paragraphs, bullets and links. It runs on desktop and phones as a web app you can install.

**New here? See [How to use Sotto](docs/guide.md)**, with a short animation for each task. The app shows the same guide under the question mark next to Settings.

## Try it now (no accounts, no keys)

Needs Node 22.12 or newer.

```
npm install
npm run dev
```

Open http://localhost:5173 in Chrome or Edge. Without cloud keys the app runs in **mock mode**: the "server" is a database in this browser, so sign-in, sync, groups and invitation emails all work without sending anything anywhere.

| Try | How |
|---|---|
| Voice | Press the red mic and talk. Tap **Title**, **Header**, **Paragraph** or **Bullet** as you go. No mic at hand? Choose **Demo voice** in the engine list at the bottom of the composer. |
| Link while recording | Tap **Mention**. The list opens while recording continues; say or type part of a name, or tap one. |
| Link while typing | Type `@` or `[[` in a note. |
| See the ranking | Settings → @ suggestions → Show scores. The three sliders change the weights. |
| Second device | Settings → Open a second device, then sign in as the same person. |
| Sharing | Sign in as Alex, open the menu at the top left → **New group…**, then **Invite** `priya@example.com`. Settings → Invitation emails shows the mail, with a link that opens it as Priya in a new tab. |
| Folder rules | In a group you own: the ⋯ next to a folder or note → **Who can edit…** |
| Files on disk | Settings → Folder on this computer (Chrome or Edge on a computer). An existing Obsidian vault works too; try it on a copy first. |

To start over in mock mode, clear the site data for localhost in your browser.

## Connect the cloud

You need a Supabase project and a Google Cloud project. Use a **new** Supabase project: the migration removes default permissions on the whole `public` schema.

### 1. Database

Create a project at supabase.com, then:

```
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push
```

### 2. Google sign-in

1. In Google Cloud Console, set up the OAuth consent screen, then create an **OAuth client ID** of type *Web application*.
2. Add this authorised redirect URI: `https://YOUR_PROJECT_REF.supabase.co/auth/v1/callback`
3. In Supabase → Authentication → Providers → Google, turn it on and paste the client ID and secret.
4. In Supabase → Authentication → URL Configuration, set **Site URL** to your app's address and add `http://localhost:5173/` and your app's address to **Redirect URLs**.

While the consent screen is in *Testing*, only the test users you list can sign in. The app asks only for name and email.

### 3. App keys

Copy `.env.example` to `.env.local` and fill it in from Supabase → Project Settings → API:

```
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_ANON_KEY=your anon or publishable key
```

Restart `npm run dev`. These two values are public by design; access is decided in the database. Never put the `service_role` key here.

### 4. Invitation emails

Put the server's secrets in `supabase/.env` (git ignores it). Choose one way to send.

**Gmail API**

```
APP_URL=https://notes.example.com
MAIL_FROM=you@gmail.com
GMAIL_CLIENT_ID=...
GMAIL_CLIENT_SECRET=...
GMAIL_REFRESH_TOKEN=...
```

To get the refresh token: enable the Gmail API in your Google Cloud project, add `https://developers.google.com/oauthplayground` as a redirect URI on the OAuth client, open the [OAuth Playground](https://developers.google.com/oauthplayground), choose *Use your own OAuth credentials* in its settings, authorise the scope `https://www.googleapis.com/auth/gmail.send` with the sending account, and exchange the code for tokens. While the consent screen is in *Testing*, Google expires this token after 7 days.

**SMTP**

```
APP_URL=https://notes.example.com
MAIL_FROM=notes@example.com
SMTP_HOST=smtp.example.com
SMTP_PORT=465
SMTP_USER=...
SMTP_PASS=...
```

Supabase blocks ports 25 and 587 from functions, so use 465 or another port your provider offers.

Then:

```
npx supabase secrets set --env-file supabase/.env
npx supabase functions deploy send-invite
```

If sending fails, or no email service is set, the invitation is still created and the app shows its link to copy.

### 5. Whisper (optional, more accurate)

Records, then transcribes on a server at a pause, a button tap, or after about 20 seconds of speech. Used where the browser has no live recognition, such as Firefox. To make it the default everywhere, set `VITE_VOICE_ENGINE=whisper`. On desktop Chrome and Edge, the browser's own recognition shows a first version in grey while you speak, and the server's text replaces it; elsewhere the text appears once it is transcribed. That first version uses the browser's speech service, so there the audio goes to it as well. Whisper is for signed-in people: signed out, the app uses the browser's recognition, or asks the person to sign in where there is none. The recording and the few words before it are sent to the transcription service you choose.

```
npx supabase secrets set WHISPER_API_KEY=...
npx supabase functions deploy transcribe
```

Each person gets 20 requests a day, counted by `use_whisper()` in the database, so apply the migrations before you deploy the function. A recording uses one request for each piece of up to 28 seconds.

`WHISPER_URL` and `WHISPER_MODEL` point it at any OpenAI-compatible endpoint. Defaults: OpenAI, `whisper-1`. For Groq, use `https://api.groq.com/openai/v1/audio/transcriptions` and `whisper-large-v3`.

### 6. Put it online

`npm run build`, then serve `dist/` from any static host **over HTTPS**: the microphone, offline mode and installing all require it. Set the `VITE_` values in the host's build settings, and make sure its address is in Supabase's Redirect URLs and in `APP_URL`. On a phone, use *Add to Home Screen*; long-press the icon for **Voice note**.

## How it works

- **Storage.** Every note lives in IndexedDB on the device, and the app never waits for the network. A linked folder is kept in step both ways, with groups under `Shared/<group>/`. Outside changes are picked up when you return to the app.
- **Sync.** Each device pulls what changed, settles conflicts, then pushes. The last write wins and the other version goes to the note's history. Edits a person was not allowed to make are kept too.
- **Access.** The closest rule wins: note, then deepest folder, then group role. Within one folder, a rule for a person beats one for everyone. The database enforces this, not just the screen.
- **Invitations.** Links work once, for 14 days, and only for the invited Google account. Only a hash of each link is stored.
- **@ ranking.** `score = w1·recency + w2·frequency + w3·context`. Recency halves every 3 days; context is TF-IDF cosine similarity between what you are writing and each note's title, tags and headings. See `src/core/ranking.ts`.
- **Voice.** `src/voice/composer.ts` splits speech at the word where a button was tapped, so you can tap mid-sentence.

```
src/core      Markdown, ranking, permissions (no browser code)
src/voice     composer and speech engines
src/storage   local vault, sync, folder mirror
src/cloud     one interface, two backends: mock and Supabase
src/editor    CodeMirror editor and reading view
src/ui        screens
supabase      database migration and the two server functions
```

`npm test` runs everything, including one set of cloud scenarios against both the mock and the real SQL (in an in-process Postgres). `npm run build` type-checks first.

## Good to know

- In Chrome and Edge, live recognition sends audio to the browser maker's speech service. It needs a connection.
- Linking a folder needs Chrome or Edge on a computer. Elsewhere notes stay in browser storage; signing in gives you a second copy.
- "Last write" uses device clocks, so a device with a badly wrong clock can win a conflict it should lose. The other version is still in history.
- Removing a device signs it out the next time it syncs. It does not erase what is already on it.
- `npm audit` lists moderate issues in `glob`/`minimatch`. They come from the PWA build plugin and are not in the built app.
