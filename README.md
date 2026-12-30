# Oche

Darts in the browser. Throw on a 3D or 2D board, or play on a real board and let your phone's camera keep score. Works with steel-tip and magnetic boards.

**Play: https://nexusmmorpg.github.io/oche/**

Games: X01, Cricket, Around the Clock, Shanghai, Count-Up, Killer and Bob's 27, for one or more players or against the computer.

## Run it

```
npm install
npm run dev
```

To try it on a phone in the same Wi-Fi, use `npm run dev:phone` and open the `https://…` network address it prints. Phones only allow the camera on https, so accept the warning about the self-made certificate.

`npm test` runs the tests, `npm run build` writes the website to `dist/`.

## Put the detector on Supabase

The detector is three files, about 28 MB together. They are in `public/models`, so the site works without Supabase. To serve them from Supabase Storage:

1. Create a project on supabase.com.
2. Copy `.env.example` to `.env.local`. Fill in `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (Project Settings > API Keys). The secret key is only for the upload. It never becomes part of the website.
3. Run `npm run upload-models`. It creates a public bucket called `models` and uploads the files.
4. Add the `VITE_MODEL_BASE_URL=…` line it prints to `.env.local` and to the settings of your host, then build again.

Each phone downloads the files once and keeps them. Every download is checked against a known checksum. Matches are stored on the device, not in Supabase.

## Host it

Supabase does not host websites, so put `dist/` on any static host.

- The camera needs https.
- GitHub Pages: build with `npm run build -- --base=/oche/` (the name of the repository) and push the contents of `dist/` to the `gh-pages` branch. It is free for public repositories.
- Send the headers `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Without them detection is slower. `vercel.json` and `public/_headers` (Netlify) already do this. On hosts that cannot send headers, `public/isolate.js` adds them in the browser.
- One file of the detection runtime is 28.7 MB. Cloudflare Pages refuses files over 25 MB.

## Scoring with the camera

Choose **Steel tip** or **Magnetic** in the setup. Prop the phone up to one side of the board, with the whole board in the picture and good light. Start with an empty board and pull all darts after each turn. The overlay follows the board, so the phone may move a little, and if the board leaves the picture the turn goes on once it is back. Pictures never leave the phone.

| | Steel tip | Magnetic |
|---|---|---|
| Finding the board | detection network | same, with the ring widths measured from the picture |
| Which way up | read from the numbers | the 20 has to be at the top, or use **Turn the 20** |
| Finding darts | detection network and comparison with the picture before | comparison with the picture before |
| Single photo | yes | no, there is no picture to compare with |

What was measured:

- Steel tip: 72 of 78 darts right in 26 real turns with a still phone, 69 of 78 with camera movement added to the same pictures. They come from the project that trained the detector, so expect somewhat less on your board.
- Magnetic: 143 of 180 darts right with a still phone and 26 of 36 with a moving one, in **computer-drawn** pictures. No real magnetic throws have been measured yet.
- Empty boards: no dart counted in 11 scenes made from real photos, with glare, shadows, an arm in the picture, changing light and focus, dim light and movement.

If in doubt nothing is counted, because a missed dart is quicker to add than a wrong one is to notice.

A wrong dart takes two taps to correct: tap it in the turn, then tap where it landed.

## Licence and credits

The detector is [dartscribe](https://huggingface.co/geforcefan/dartscribe) by geforcefan, under AGPL-3.0. This project uses the same licence (see `LICENSE`). If you put the site online, you have to offer its source code to the people who use it.
