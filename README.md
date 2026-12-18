# Class Queue

A classroom song-request app for Spotify.

- **Students** open the class link, type their name, search Spotify, and request up to 3 songs. They see whether each song is waiting, approved, sent to Spotify, or not approved (with your note), plus what's playing now and what's up next.
- **You (the teacher)** sign in at `/teacher`, connect your Spotify Premium account once, then approve or reject requests. Approved songs go into your Spotify queue with one click, or automatically if you turn that on.

Only *you* sign in to Spotify. Students never need a Spotify account, which keeps the app inside Spotify's limit of 5 users for personal developer apps.

**What you need:** a Spotify Premium account (you have this), a free GitHub account, and a free Render account. Setup takes about 20 minutes.

---

## Step 1 — Put the code on GitHub

1. Sign in at github.com → **New repository** → name it `class-queue` → **Create repository**.
2. Click **uploading an existing file**, drag in everything from this folder (`server.js`, `package.json`, `render.yaml`, `README.md`, `.gitignore`, and the `public` folder), then click **Commit changes**.

## Step 2 — Put the app online with Render

1. Sign in at render.com with your GitHub account.
2. **New → Web Service** → pick your `class-queue` repository.
3. Settings: Runtime **Node**, Build command `npm install`, Start command `npm start`, Instance type **Free**.
4. Under **Environment Variables**, add:
   | Name | Value |
   |---|---|
   | `TEACHER_PASSWORD` | a password only you know |
   | `SESSION_SECRET` | any long random text (mash the keyboard — 30+ characters) |
5. Click **Create Web Service**. When it finishes, copy your app's address from the top of the page, e.g. `https://class-queue-abcd.onrender.com`.

## Step 3 — Create your Spotify developer app

1. Go to developer.spotify.com/dashboard and sign in **with your Premium account**.
2. **Create app**:
   - App name: `Class Queue`, any description
   - **Redirect URI:** your Render address + `/auth/callback`, e.g. `https://class-queue-abcd.onrender.com/auth/callback` → click **Add**
   - Under "Which API/SDKs", tick **Web API**
   - Agree to the terms → **Save**
3. Open the app's **Settings**. Copy the **Client ID**, then click **View client secret** and copy it.
4. If there's a **User Management** tab, add your own Spotify name and email there.

## Step 4 — Give Render your Spotify keys

Back on Render → your service → **Environment** → add:

| Name | Value |
|---|---|
| `SPOTIFY_CLIENT_ID` | the Client ID |
| `SPOTIFY_CLIENT_SECRET` | the Client secret |

Save. Render restarts the app by itself.

## Step 5 — Connect and share

1. Open `https://YOUR-APP.onrender.com/teacher` and sign in with your `TEACHER_PASSWORD`.
2. Click **Connect Spotify** and approve.
3. Open Spotify on the computer or speaker you'll play from and start playing something.
4. Copy the **Student link** from the teacher page and share it with your class (or put it on a QR code).

---

## Using it in class

- **To review:** listen with "Listen in Spotify", add an optional note ("clean version please"), then Approve or Reject.
- **Approved:** reorder with ↑ ↓, then **Send to Spotify** one at a time or **Send all to Spotify**. Songs go to the end of your Spotify queue.
- **Send to Spotify as soon as I approve:** turns approve-and-queue into one click.
- **Block explicit songs** (on by default): explicit tracks show as "not allowed" for students and can't be requested.
- **Class code:** optional. If you set one, students need it to join.
- **Songs each:** change the 3-song limit (1–10).
- **Start a new round:** clears all requests for a fresh class period.

A slot frees up for a student when you send their song to Spotify or reject it.

## Good to know

- **Spotify must be open and playing on a device** for "Send to Spotify" to work. If you get "No active Spotify device", press play in Spotify and try again. You can also pick a specific device under **Play on**.
- **Render's free plan goes to sleep** after a while with no visitors. The first visit afterwards takes up to a minute to load. A restart can also wipe saved data, so you may need to click **Connect Spotify** again and start a fresh round. That usually means once per class session, and it's fine for this kind of app. To keep data between restarts, upgrade the service, add a **Disk** mounted at `/var/data`, and add the environment variable `DATA_DIR=/var/data`.
- **Student names aren't verified.** The 3-song limit applies per browser and per name. If a student uses a classmate's name, they share that classmate's slots.
- **Spotify's limits:** search shows up to 10 results, and Spotify slows apps down when they make too many requests. The app limits how fast each student can search so the class stays under that.

## Running it on your own computer (optional)

Install Node.js 18 or newer, then in this folder:

```
npm install
TEACHER_PASSWORD=yourpassword SPOTIFY_CLIENT_ID=... SPOTIFY_CLIENT_SECRET=... npm start
```

(On Windows PowerShell, set each one first: `$env:TEACHER_PASSWORD="yourpassword"`, and so on.)

Open `http://127.0.0.1:3000/teacher`. In the Spotify dashboard, add the redirect URI `http://127.0.0.1:3000/auth/callback`. Spotify accepts `127.0.0.1` but not `localhost`. Students can only reach it if they're on a network that can see your computer, so hosting on Render is easier for a class.
