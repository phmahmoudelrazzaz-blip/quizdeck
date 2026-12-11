# QuizDeck

A presentation website with live quizzes. You show slides on the big screen; your audience joins on their phones with a room code, answers quiz questions live, and every score is saved.

## What's inside

| Page | Who | What it does |
|---|---|---|
| `/` | Audience | Join with room code and name, answer quizzes, see own score and rank |
| `/host` | You | Sign in, list presentations, create, edit, delete, start a live session |
| `/edit?id=…` | You | Edit slides: content slides (title, text, image link) and quiz slides (2 to 6 answers, time limit, points) |
| `/present?code=…` | You | Full-screen presenter: join screen with QR code, slides, live quiz with timer, answer chart and leaderboard. Private mode (on by default) hides names and results from this shared screen |
| `/console?code=…` | You | Private console (button on the presenter bar): controls, live answer counts, who answered what, full scores, and the switches for private mode. Keep it off the shared screen |
| `/results` | You | Every past session: leaderboard, per-question answers, CSV download for Excel |

Scoring: a correct answer earns between 50% and 100% of the question's points, more for answering faster. Wrong or no answer earns 0. Players who refresh or lose connection rejoin automatically with their score.

Presenter keys: Right arrow, Space, Enter or a clicker's Page Down go forward (and open/reveal quizzes). Left arrow or Page Up go back. `F` full screen, `J` join screen, `H` hide or show the control bar.

## Run it on your laptop (simplest, scores stay on your computer)

1. Install Node.js 18 or newer from https://nodejs.org
2. In this folder run:
   ```
   npm install
   PRESENTER_PASSWORD=your-secret npm start
   ```
   On Windows PowerShell: `$env:PRESENTER_PASSWORD="your-secret"; npm start`
3. Open http://localhost:3000/host and sign in.
4. For the audience to join, your laptop and their phones must be on the same Wi-Fi. They open `http://<your-laptop-IP>:3000` (the join screen shows the address you opened the site with, so open the presenter page using your IP too, e.g. `http://192.168.1.20:3000/host`).

## Put it online with permanent scores (free)

The app runs on Render's free plan and keeps everything (presentations and scores) in a free Neon Postgres database, so nothing is lost when the site restarts.

1. **Database (Neon):** sign up at https://neon.com (no card needed), create a project, and copy its connection string. It looks like `postgresql://user:password@ep-xxx.neon.tech/neondb?sslmode=require`. The app creates its tables by itself.
2. **Code (GitHub):** put this folder in a GitHub repository (private is fine).
3. **Website (Render):** sign up at https://render.com with GitHub, choose New, then Blueprint, and pick the repository. Render reads `render.yaml` and asks for two values:
   - `PRESENTER_PASSWORD`: the password you will use to sign in as presenter.
   - `DATABASE_URL`: the Neon connection string from step 1.
4. When the deploy finishes, open `https://<your-app>.onrender.com/host` and sign in.

Good to know: a free Render site falls asleep after about 15 minutes with no visitors and takes up to a minute to wake. Open the site a couple of minutes before you present. A live session lives in the server's memory, so if the site restarts in the middle of a presentation, start a new session; scores already given are kept.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `PRESENTER_PASSWORD` | `changeme` | Password for the presenter pages. Always change it. |
| `PORT` | `3000` | Port to listen on (hosts usually set this). |
| `DATABASE_URL` | (none) | Postgres connection string. When set, everything is saved in the database. |
| `DATA_DIR` | `./data` | Used only without `DATABASE_URL`: where presentations and results are saved as files. |
