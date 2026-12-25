# जिम कमेंट्री · Gym Commentary

Do squats in front of your phone and hear them called live like a cricket match.

**Try it on your phone: https://gym-commentator.gym-commentator.workers.dev**

Built for the "Hit the Gym" resolution in the Sarvam Year-End Hackathon 2026.

## How it works
1. The phone's camera feeds a pose model that runs **on the phone**. The video never leaves it.
2. A rep counter reads the hip, knee and ankle angles and counts each squat on the way up.
3. The count is shouted at once from clips prepared before the set.
4. The rep number, speed and depth go to a small server, which returns a live line of commentary.
5. Joint angles are checked for posture: chest dropping too far forward (side view), knees caving in (front view),
   dropping too fast, and stopping too high. The commentator corrects you during the set.
6. After the set you get a score out of 100 for depth, control, steady tempo and reps finished, read out loud.
   It scores the set, never your body, and it is a guide for fun, not medical or coaching advice.

| Sarvam model | Job |
|---|---|
| Bulbul v4 Flash | Speaks every count, shout and live line |
| Sarvam 105B Conversations | Writes the live commentary from the rep data, and the praise on the score card |

## Is it fast enough?
Measured on 25 December 2026, 8 runs each, from the developer's computer ([raw results](docs/latency-api.json)):

| | Typical | Slowest |
|---|---|---|
| Live line written by Sarvam 105B, until its audio starts arriving | 320 ms | 392 ms |
| Bulbul v4 Flash alone, until audio starts arriving | about 150 ms | 210 ms |

Add `?debug` to the app's address to see the delay from rep to sound on your own phone.

## Run it
Needs Node 22 or later, a [Sarvam API key](https://docs.sarvam.ai) and, to deploy, a Cloudflare account.
```
npm install
cp .env.example .env      # then add your key
npm run dev               # http://localhost:8787
npm test
npx wrangler secret put SARVAM_API_KEY
npm run deploy
```

Joining the team? Start with the [teammate plan](docs/TEAMMATE_PLAN.md).

## Limits today
One exercise (squats) and one language (Hindi). More of both are on the way, with voice commands.
The posture and score limits were tuned on computed and drawn figures, and still need testing with real people.
