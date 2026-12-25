# Teammate plan · 26 to 29 December

Team MetalPetal, "Hit the Gym" track. Everything closes at **12 AM IST on 30 December**, so we stop adding features at **6 PM on the 29th**.

The app counts your squats on the phone and calls them live like a cricket match, using Sarvam's models. It also corrects your posture and scores each set out of 100. Try it first: https://gym-commentator.gym-commentator.workers.dev

## Who owns what

| | You | Sushant |
|---|---|---|
| Work | Phone testing, 9 more languages, exercise guide, demo video | Rep counting, posture check, score and player card, voice commands and workout log, server, deploys |
| Files | `shared/lang/`, `guide.html`, `src/guide/`, `docs/testing.md`, `docs/demo-script.md` | Everything else, including `shared/phrases.ts`, `src/main.ts`, `vite.config.ts` and `worker/` |

If you need a change in one of Sushant's files, ask him or open an issue instead of editing it. That way we don't undo each other's work.

## Set up
1. Get added as a collaborator, or fork the repo.
2. Make your own Sarvam API key. Don't share keys in chat, and never commit `.env`.
3. Follow "Run it" in the [README](../README.md), up to `npm test`. You don't need a Cloudflare account.
4. Read [CONTRACT.md](CONTRACT.md) to see how the pieces fit.
5. Work on branches such as `lang/tamil`, commit every day, and open small pull requests into `main`. Run `npm test` and `npm run build` before each one.

## 1. Test on real phones (26 Dec, first)
So far the app has only been tested with a drawn figure on a computer, so this comes before anything else.

- Open the live link with `/?debug` at the end. Stand about 2 metres back, side-on, and do 2 sets of 10. Then do 1 set facing the camera.
- Leaning too far forward is only checked from the side or at an angle, and knees caving in only from the front.
- Try at least one Android phone, one iPhone if you can, a dim room, and loose clothes.
- For each set, write down in `docs/testing.md`: phone, browser, camera view, real reps, counted reps, "rep to sound" time, score, any correction that was wrong or missing, and anything odd. Use no names or photos of people.
- Don't do a bad squat with weights just to test a correction. Stop if anything hurts.

**Done when:** 6 sets are logged, and Sushant knows about every wrong count and wrong correction.

## 2. Nine more languages (26 and 27 Dec)
Hindi works today. Add Bengali, Tamil, Telugu, Kannada, Malayalam, Marathi, Gujarati, Punjabi and Odia. Check the exact codes and voices in the [Sarvam docs](https://docs.sarvam.ai).

- Make one file per language, such as `shared/lang/ta-IN.json`, in this shape: `{ "voice": "<one Bulbul v4 Flash voice>", "phrases": { "n1": "...", "start": "..." } }`
- Use the same ids as the `hi-IN` block in `shared/phrases.ts`: counts `n1` to `n30`, plus every shout and posture correction.
- Write a first draft with Sarvam 105B or Mayura. Then have someone who speaks the language fix it. It should sound like a cricket commentator, not a translation.
- Keep counts to one word. Keep shouts and corrections under about 2 seconds, so they finish before the next rep. Only `start`, `done` and `lost` can be longer.
- Pick a voice that sounds right for each language.
- Start with Tamil and Bengali, and open a pull request for those two. Sushant connects them to the app, then you do the rest.

**Done when:** each file has every id, you have listened to it, and a speaker has checked it. Two good languages are better than nine poor ones.

## 3. Exercise guide (27 and 28 Dec)
A page where people look up an exercise and hear how to do it in their language.

- Build it as its own page: `guide.html` with code in `src/guide/`. Match the app's look (colours and fonts are in `src/style.css`).
- Run `npx vite` and open `/guide.html` to see it while you work. The live build only includes `index.html` for now, so tell Sushant when your first version is ready and he will add the page.
- Start with 8 exercises: squat, lunge, push-up, plank, glute bridge, shoulder press, bicep curl and jumping jack.
- Take the written steps from [free-exercise-db](https://github.com/yuhonas/free-exercise-db). Its text is free to reuse, but its README says not to assume that its photos are. Don't use photos or videos from Hevy or any other app.
- Record your own short clips (5 to 8 seconds, silent, under 2 MB each), or draw simple figures.
- Translate the steps with Mayura once, check them, and save them in the repo, so the page doesn't call the API on every visit.
- Reading steps aloud with Bulbul needs a server change. Tell Sushant when the page is ready for it.

**Done when:** all 8 exercises open on a phone, with steps in Hindi and English and a clip or drawing each.

## 4. Demo video (28 and 29 Dec)
- Write a one-page script in `docs/demo-script.md`, 60 to 90 seconds long. Suggested order: a real set with live commentary in the first 10 seconds, a posture correction, the player card, a second language, the guide, then how Sarvam is used.
- Film it on the 28th with the live app. Keep the app's own sound, with no speeding up and no fake counts.
- Share the cut by 2 PM on the 29th, so there is time to fix it.

**Done when:** the video plays from a public link and shows only things that really work.

## If time runs short
Do them in this order: phone testing, Tamil and Bengali, demo video, exercise guide, the other languages.

## Hackathon admin
- You must already be registered on Luma with your own email, because registration has closed.
- Use the team name **MetalPetal**, spelled exactly like that, in every update you send.
- The organisers will share the team form and the final submission details on Discord, so keep an eye on it.
