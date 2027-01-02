# The cloud

The service behind Sir Code's accounts, on Cloudflare. `Desk` is one object that
signs people in, and every account has an `Account` of its own with its devices and
its chats. `Brain` is the whole chat server for one account: the agent of a phone
without a computer. Below is also the probe that measured what the free plan
allows.

## Run the service

Nothing is deployed by itself. The code is in `src/worker/cloud/`.

1. Deploy it: `bunx wrangler deploy --config cloud/wrangler.jsonc`. Note the address,
   such as `https://sir-code-cloud.<name>.workers.dev`.
2. Set up at least one way to sign in. The app shows only those that are.

   | Way | What you need | Secrets |
   | --- | --- | --- |
   | Google | Free. In Google Cloud an OAuth client of the type "Web application" with the redirect address `<address>/v1/auth/google/finish` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
   | E-mail | A Resend account and a domain of your own, confirmed there. Free up to 100 mails a day | `MAIL_KEY`, `MAIL_FROM` such as `Sir Code <hello@example.com>` |
   | Apple | The Apple Developer Program, 99 $ a year: a Services ID with the return address `<address>/v1/auth/apple/finish`, and a key for Sign in with Apple | `APPLE_SERVICES_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` |

   Each secret: `bunx wrangler secret put <NAME> --config cloud/wrangler.jsonc`, or in
   Cloudflare's dashboard: the worker, Settings, Variables and Secrets.
3. Give it a secret of its own, which seals the keys that people add for the agent:
   `openssl rand -base64 32 | bunx wrangler secret put KEYS_SECRET --config cloud/wrangler.jsonc`.
   Without it a phone cannot work without a computer. If it is lost or changed,
   everyone has to add their keys again.
4. Say who may make an account, in one more secret, `INVITED`: mail addresses with
   spaces between, or `*` for everyone. Without it nobody can. It is a secret so that
   the addresses are in no file of the repository.
5. Put the address in `service` in `package.json` and build the app. To try it
   first, start the app with `SIRCODE_SERVICE=<address>`. An address at `workers.dev`
   has the name of your Cloudflare account in it, and `service` is public with the
   repository.

An account holds 100 MB of chats, 25 MB at most in one, and 20 devices. Each device
asks once a minute, about 1,440 requests a day, so the free plan with its 100,000
requests is enough for about 70 devices that are always on. A phone that is open and
works in the cloud asks about 15 times a minute, and more while it answers. After that the
Workers Paid plan is needed.

The service keeps the mail address, the name, the devices and the chats. It has the
key of the chats, so you could read them: say so in your privacy policy. Logs are
off. Deleting an account deletes all of it.

## What the free plan allows

Measured on 23 December 2026, on a new free account, with SQLite-backed objects
and compatibility date 2026-09-29. Cloudflare can change any of it.

**The gate is passed for ordinary turns, and long answers need a limit of their
own.** A real turn with an ordinary answer, or with 39 tool calls, used at most
0.64 s of the 30 s an alarm has, and every alarm starts with a new budget of
requests. But an answer of 50,000 pieces used up to 30 s, and three such answers
at once were killed, 3 times of 3. What costs is the number of pieces, not the
bytes, so a segment has to end by pieces: **10,000, counted over all replies the
alarm runs** (see "A long answer").

| What | Result | Confidence |
| --- | --- | --- |
| CPU of one alarm | **30 s in total**, waiting not counted | High |
| CPU of the Worker in front of the objects | 10 ms by Cloudflare's rules; runs of 40 ms often pass, and are sometimes refused | Low |
| Rows of storage, all objects of the account together | **100,000 written and 5 million read a day**; past it every object stops until 00:00 UTC | High |
| Requests to the outside in one alarm | **50**, then every one is refused | High |
| The next alarm | starts from zero | High |
| A request coming in to the object | starts both budgets again, CPU and requests | High |
| Requests to other objects in one alarm | **1,000**, counted apart from the 50 | High |
| A deploy while an alarm runs | the alarm goes on, on the old code | Medium |
| Time one alarm may run | **15 minutes**, also when it only waits | High |
| CPU of a real turn, ordinary answer of 3,300 letters | **0.1 to 0.6 s** | High |
| CPU of a long answer | **0.12 to 0.92 ms a piece**, more the slower it comes | Medium |
| The whole worker | 1,130 KiB, 309 KiB compressed, starts in 6 to 34 ms | High |

An object that is asked anything while it works gets new budgets, so a
measurement that watches it measures nothing. Unless said otherwise, nothing
asked the objects below until they were done.

### CPU of an alarm

A loop burned a known amount of CPU in an object, from 5 ms up. What ended it is
Cloudflare's own outcome, from `wrangler tail`; what it had saved before and
after each part agrees.

- 5, 10, 20, 50, 100 and 500 ms pass, in an alarm and in a request. So do
  longer runs: no smaller limit showed up below 30 s. The same loop took up to
  20 times longer in some runs, so the figures here are recorded CPU.
- An object that used about 50 s of CPU a minute for four minutes, in several
  alarms and with requests coming in, was not punished for it.
- Single runs without a pause were killed at 32.0 to 32.5 s of recorded CPU:
  9 alarms and 3 requests. One request got through with 32.2 s. Two of the alarms
  were meant to pause between parts, but died inside the first one.
- Waiting between parts does not renew the limit. 90 s of work in parts of
  about 0.15 s was killed every time nothing asked: after 286, 230, 278 and 289
  parts, each at 32.5 s of CPU. One more was killed after 54 s on the clock with
  only 15.8 s recorded for the run; it had been asked once, and that figure is
  per run, which is too low (below).
- **A request to the object does renew it.** The same work with one small
  request every 10 s ran all 600 parts, 4 times of 4. Whether a WebSocket
  message does the same was not measured.
- A killed alarm is run again after 2 to 3 seconds, with `retryCount` 1 and
  empty memory. What was written to storage before is there. The probe's second
  run only notes this and ends, so nothing here shows that a retry of the same
  work would get through.
- In the last round each length ran 3 times in an alarm and 3 times in a request,
  asked every second from the third second on, which work without a pause cannot
  answer.
  All up to 10 s passed (1.6 s and 7.9 to 9.2 s recorded for the longest two),
  except one request of 0.4 s that ended with an exception; its text was not
  recorded.

`cpuTime` in the logs is not the CPU of an alarm that waits: it showed 9 s for
one that used about 70. The per-minute analytics of the object are right: they
show 32.5 s and one `exceededCpuErrors` for a killed alarm.

### CPU of the Worker in front

It passes requests on, and that costs 0.3 to 2 ms each. Work of its own gave no
clear limit. The lengths below are what the loop was meant to take; the CPU is
Cloudflare's own figure.

- One run a second, 30 of each length, meant to take 1, 2, 4, 7, 10, 20 and
  50 ms: **none of 210 was refused**. The recorded CPU went up to 51 ms, about
  38 ms for most of the last 30.
- An earlier series of the same kind lost the last 6 of its 30 runs meant to
  take 4 ms, and none at 1, 2, 7, 10 and 20 ms.
- In bursts, runs meant to take up to 100 ms passed at first, and later most of
  those from 5 ms up were refused with 503. Refused runs were recorded at 10, 24
  and 911 ms, passed ones at 6.5 to 103 ms.

So a run over 10 ms may be refused, and it cannot be told when. The Worker in
front should only pass requests on.

### Requests

An alarm asked for more than it may have, and nothing asked the object
meanwhile. Each line held for the first alarm and for the one set right after it.

| Requests, in one alarm | Answered |
| --- | --- |
| 60 to the probe's own public address, at once | 50, the 51st and all later refused (3 objects) |
| 160 over 40 s | 50, the 51st and all later refused (2 objects) |
| The same, with a request coming in every 3 s | all 160 (2 objects) |
| 3,000 to another object | 1,000, then refused (1 object) |
| The same, with a request coming in every second | all 3,000 (1 object) |

So a request coming in renews the budget, and one alarm on its own has 50. The
refusal reads `Too many subrequests by single Worker invocation`; for other
objects, `Too many API requests`. A public page of Cloudflare's gave the same
50. A request the object sent to itself had 50 of its own, but did not give the
alarm behind it any more. 3,000 writes to the object's own storage are not
counted.

The real budget is the 50 the plan assumed, so a segment of 40 is 80% of it.

### Rows of storage

Cloudflare gives a free account 5 million rows read and 100,000 rows written a
day, **for all its objects together**. These measurements used that up at 14:17
UTC: from then on every object of the account, also one that stores
nothing, answered `Exceeded allowed rows read or written in Durable Objects free
tier`. With one shared service this stops every user at once, until 00:00 UTC.
Which of the two ran out was not recorded; the account's figures point to the
rows written.

A turn in a chat of 100 messages, without what the probe adds:

| Turn | Rows read | Rows written | Such turns a day, all users together |
| --- | --- | --- | --- |
| Ordinary answer | 164 | 18 | 5,500, by rows written |
| Long paced answer, 50,000 pieces | 164 | 18 | 5,500, by rows written |
| 39 tool calls, then a short answer | 4,181 | 22 | **1,200, by rows read** |

The length of the answer and its pace change nothing, because the app writes the
answer once, at the end. Each tool call reads the whole chat again, about 100
rows here, so a longer chat costs more. Not included, and to be added per
segment: the alarm itself (setting one is a row written), saving where a segment
ended, and anything written for the phone while an answer streams. A single row
saved every second would cost 600 in ten minutes, as much as 33 ordinary turns.

How it was counted: the analytics of the objects give 4,267 rows read and 682
written for every ordinary and long run, and 8,285 and 687 with 39 tool calls,
all with the filling of the chat. The same code run on a local copy of the
platform gave the share of each step; its totals are 1 row and 39 rows away from
Cloudflare's.

### How long an alarm holds a silent stream

Eighteen alarms waited on a response that said one line and then nothing, or a
line every 20 s, or on no response at all. All of them were ended at 900 s and
run again 2.5 s later; the outcome, where recorded, was `exceededWallTime`. The
silent streams, from the probe's own Worker or another object, never broke.
Nothing asked the objects anything meanwhile, except in the first half minute
of five of them.

**Not explained:** one of the twelve alarms that wrote to storage every 20 s
by a timer stopped writing after 300 s, though it was still alive and was ended
at 900 s like the others. Eight more like it did not repeat this.

### A deploy

No alarm that was running during a deploy was interrupted by it: 18 of 18, over
five deploys.

- Changed code, nothing asking: 3 alarms ran to their end 3.5 minutes later.
- Changed code, and a request from the new Worker every 10 s: 3 alarms were
  still at work after 2 minutes, on the old code.
- The same code deployed again: 12 alarms ran on, for 1 to 4.7 minutes.

What happens later than that, or to an object that only sleeps, was not measured.

- For some minutes after a deploy a new object can still start on the version
  before, while the Worker in front of it is already new.
- **Not explained:** an object that was new, or not used since the last deploy,
  and burned CPU at once was often ended with `Durable Object reset because its
  code was updated`: 17 times seen, mostly after 1 to 4 seconds, up to 32
  minutes after the last deploy. Its alarm was run again; whether the same work
  then holds was not measured. One real turn, started seconds after a deploy, was
  cut off and run again too; why was not recorded. None of the 61 alarms with
  real turns after that was, apart from the 3 killed for their CPU. Treat it as a
  crash that can come at any time.

### A real turn

The probe runs the app's own code, not a copy: `POST /api/chat` through
`src/worker/index.ts`, over the object's SQLite, in a chat of 100 messages whose
replies have tool work behind them. Another object plays the model. CPU is from
the object's per-minute analytics, and includes building the prompt and saving
the reply. The time on the clock, which CPU cannot exceed, agrees.

| Turn, one in an alarm, 3 objects each | CPU |
| --- | --- |
| Prompt and an answer of 50 letters | 0.06 to 0.11 s |
| Ordinary answer: 3,296 letters in 824 pieces, 200 KB on the wire, all at once | 0.23 to 0.49 s |
| The same with 3 ms between the pieces | 0.27 to 0.61 s |
| 39 tool calls, then a short answer | 0.41 to 0.64 s |

These include filling the object with the chat. Many turns in one alarm came
cheaper: the ordinary answer took 0.12 to 0.33 s each, over 250 turns in 13
objects. Two turns of 39 tool calls in one alarm go over its 50 requests: the
second failed when nothing asked the object.

Not included: encrypting for the phone, which the app does not do in this place
yet, and tools that work on files.

### A long answer

A model sends an answer in pieces of a few letters. Answers of 200,000 letters,
one piece per write, each kind in three objects:

| Answer | On the wire | Pieces | CPU of the alarm | A piece |
| --- | --- | --- | --- | --- |
| All at once | 12.2 MB | 50,000 | 6.0, 7.0, 8.0 s | 0.12 to 0.16 ms |
| 3 ms between pieces | 12.2 MB | 50,000 | 12.7, 13.4, 14.4 s | 0.25 to 0.29 ms |
| 3 ms, each piece twice as large on the wire | 25.3 MB | 50,000 | 13.3, 14.9, 30.1 s | 0.27 to 0.60 ms |
| 3 ms, five times the letters in a piece | 2.6 MB | 10,000 | 2.5, 2.7, 3.0 s | 0.25 to 0.30 ms |
| 20 ms, one reply | 3.0 MB | 12,000 | 4.2, 5.1, 5.4 s | 0.35 to 0.45 ms |
| 20 ms, three replies at once | 8.9 MB | 36,000 | 13.3, 13.4, 25.4 s | 0.37 to 0.71 ms |
| 3 ms, three replies at once | 36.5 MB | 150,000 | **killed at 32.5 s**, 3 of 3, after 74, 129 and 129 s | about 0.25 to 0.45 ms |

The answers at 20 ms were to have 25,000 pieces, but the app gives a model 240 s
and ended them there with "The model took too long to answer."; the row shows
what had arrived.

- **Pieces cost, not bytes and not letters.** Twice the bytes in a piece made
  no difference beyond the spread between objects; five times the letters
  neither.
- **The slower they come, the more each costs**, up to 40 ms apart. Reading
  alone, without the app, took 10.3 s for the 50,000 pieces at 3 ms.
- **Some objects pay twice as much for the same work**, from their first minute
  to their last. It is not known why, so the dearer ones are what counts.

The planned end of a segment, 16 MB, does not protect an alarm: one was killed
after about 18 MB, and three replies at 20 ms used 25.4 s for 8.9 MB. The
following ran 15,000 pieces in one alarm, four objects each:

| 15,000 pieces | CPU of the alarm |
| --- | --- |
| One reply, 3 ms | 4.0, 4.1, 4.1, 7.6 s |
| Three replies, 3 ms | 3.6, 3.8, 6.5, 6.8 s |
| Three replies, 20 ms | 5.0, 5.2, 5.8, 5.9 s |
| Three replies, 40 ms | 6.4, 6.4, 12.0, 13.7 s |

The worst is 0.92 ms a piece. **10,000 pieces** then take about 9 s, which leaves
the 15 s, half of the limit, with room for a dearer case than those seen. Slower
answers were cheap by the minute: three replies at 100 ms took 0.6 to 0.9 s of
CPU a minute, and at 400 ms 0.2 to 0.5 s, four objects each. Ten minutes of that
stay under 15 s too, though perhaps none of the dearer objects was among them.

- A piece is one event of the model's stream. Counting reads from the network
  would not do: a read can hold many events or half of one.
- The count has to stop an answer in the middle, or be looked at while it
  streams. Checked only between requests to the model, three answers begun
  together can pass 100,000 pieces before anyone looks.
- Bytes read by tools were not measured, apart from the 39 small tool calls. A
  limit in MB for those still rests on nothing here.

### Size

| What | Bytes |
| --- | --- |
| An object with one empty table | 12,288 |
| The app's whole schema, empty | 356,352 |
| With a chat of 100 messages and its tool work | 1,548,288 |
| A row with a 36-letter key and 10, 100, 1,000, 10,000 or 100,000 letters | 111, 209, 1,417, 10,322, 100,557 |

## Measure again

It needs a free account with a `workers.dev` address, and a token that may edit
Workers and read analytics. It makes one Worker, `sir-code-probe`, behind a
secret it draws for the run, and deletes it.

```sh
export CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=…
node cloud/probe/run.mjs deploy       # then wait five minutes
node cloud/probe/run.mjs turn         # or any other below
node cloud/probe/run.mjs recorded 60  # Cloudflare's figures for the last 60 minutes
node cloud/probe/run.mjs delete
```

| Command | What it measures |
| --- | --- |
| `budget` | requests in one alarm and the next, alone and with requests coming in |
| `turn` | real turns, one in an alarm |
| `long`, `limit`, `slow` | long answers, 15,000 pieces, answers that come slowly |
| `cpu`, `renewal` | single runs of 5 ms to 40 s; work in parts, alone and asked |
| `worker` | the Worker in front |
| `size`, `hold`, `redeploy` | storage, a silent stream, a deploy |

`recorded` can miss minutes, and different ones each time: ask again until the
minutes of an object have no gap. A turn that failed is counted in `failedTurns`.
Filling one chat writes 660 rows, so all commands in one day do not fit the free
allowance: `long`, `limit` and `slow` alone write about 60,000.
Run `cpu` and `renewal` alone: an object killed for its CPU can take others with
it. The repository's own typecheck leaves the probe out; check it with
`bunx tsc --noEmit -p cloud/probe`.
